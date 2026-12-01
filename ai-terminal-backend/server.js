const express = require('express');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TWELVEDATA_API_KEY = process.env.TWELVEDATA_API_KEY;

// ១. មុខងារគណនា EMA 50
function calculateEMA(candles, period = 50) {
  if (candles.length < period) return null;
  const k = 2 / (period + 1);
  // ចាប់ផ្ដើមដោយ SMA ៥០ ដើមដំបូង
  let ema = candles.slice(0, period).reduce((sum, c) => sum + c.close, 0) / period;
  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
  }
  return Number(ema.toFixed(4));
}

// ២. មុខងារគណនា Stochastic Oscillator (14, 3, 3)
function calculateStochastic(candles, kPeriod = 14, smoothK = 3, dPeriod = 3) {
  if (candles.length < kPeriod + smoothK + dPeriod) return null;

  // គណនា Raw %K
  const rawK = [];
  for (let i = kPeriod - 1; i < candles.length; i++) {
    const slice = candles.slice(i - kPeriod + 1, i + 1);
    const highestHigh = Math.max(...slice.map(c => c.high));
    const lowestLow = Math.min(...slice.map(c => c.low));
    const val = highestHigh === lowestLow
      ? 50
      : ((candles[i].close - lowestLow) / (highestHigh - lowestLow)) * 100;
    rawK.push(val);
  }

  // គណនា Smoothed %K (3-period SMA of rawK)
  const kLine = [];
  for (let i = smoothK - 1; i < rawK.length; i++) {
    const avg = rawK.slice(i - smoothK + 1, i + 1).reduce((a, b) => a + b, 0) / smoothK;
    kLine.push(avg);
  }

  // គណនា %D (3-period SMA of kLine)
  const dLine = [];
  for (let i = dPeriod - 1; i < kLine.length; i++) {
    const avg = kLine.slice(i - dPeriod + 1, i + 1).reduce((a, b) => a + b, 0) / dPeriod;
    dLine.push(avg);
  }

  const latestK = Number(kLine[kLine.length - 1].toFixed(2));
  const latestD = Number(dLine[dLine.length - 1].toFixed(2));
  let status = 'Neutral';
  if (latestK >= 80 && latestD >= 80) status = 'Overbought (តំបន់លក់)';
  else if (latestK <= 20 && latestD <= 20) status = 'Oversold (តំបន់ទិញ)';

  return { k: latestK, d: latestD, status };
}

// ៣. មុខងារទាញទិន្នន័យទៀន ១០០ ដើម (OHLC) ពិតប្រាកដ
async function fetchCandles(symbol, tf) {
  if (symbol === 'BTCUSD') {
    const tfMap = { '5': '5m', '15': '15m', '60': '1h', '240': '4h', 'D': '1d' };
    const interval = tfMap[tf] || '15m';
    const url = `https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=${interval}&limit=100`;
    const res = await fetch(url);
    const data = await res.json();
    return data.map(c => ({
      time: new Date(c[0]).toISOString(),
      open: parseFloat(c[1]),
      high: parseFloat(c[2]),
      low: parseFloat(c[3]),
      close: parseFloat(c[4])
    }));
  }

  const tdSymbol = symbol === 'XAUUSD' ? 'XAU/USD' : `${symbol.slice(0, 3)}/${symbol.slice(3)}`;
  const tfMap = { '5': '5min', '15': '15min', '60': '1h', '240': '4h', 'D': '1day' };
  const interval = tfMap[tf] || '15min';
  const url = `https://api.twelvedata.com/time_series?symbol=${tdSymbol}&interval=${interval}&outputsize=100&apikey=${TWELVEDATA_API_KEY}`;

  const res = await fetch(url);
  const data = await res.json();
  if (!data.values) throw new Error(data.message || 'មិនអាចទាញទិន្នន័យទីផ្សារបានទេ');

  return data.values.reverse().map(c => ({
    time: c.datetime,
    open: parseFloat(c.open),
    high: parseFloat(c.high),
    low: parseFloat(c.low),
    close: parseFloat(c.close)
  }));
}

// ៤. Endpoint សម្រាប់ Frontend ហៅមកវិភាគ
app.post('/api/analyze', async (req, res) => {
  try {
    const { symbol, timeframe } = req.body;
    const candles = await fetchCandles(symbol, timeframe);
    const lastPrice = candles[candles.length - 1].close;

    // គណនា Indicators លើទៀន ១០០ ដើម
    const ema50 = calculateEMA(candles, 50);
    const stoch = calculateStochastic(candles, 14, 3, 3);
    const trendVsEma = ema50 ? (lastPrice > ema50 ? 'Bullish (Price above EMA 50)' : 'Bearish (Price below EMA 50)') : 'N/A';

    // ផ្ញើតែទៀន ៣០ ដើមចុងក្រោយ + តម្លៃ Indicators ឱ្យ Gemini ដើម្បីឱ្យវិភាគលឿន និងច្បាស់
    const recentCandles = candles.slice(-30);

    const prompt = `
You are an expert institutional trader specializing in Smart Money Concepts (FVG, Liquidity, Market Structure), EMA 50 Trend Filtering, and Stochastic (14,3,3) momentum confirmation.

Analyze ${symbol} on timeframe ${timeframe}:
- Current Price: ${lastPrice}
- EMA 50: ${ema50} (${trendVsEma})
- Stochastic (14,3,3): %K = ${stoch?.k}, %D = ${stoch?.d} (${stoch?.status})
- Last 30 OHLC Candles:
${JSON.stringify(recentCandles)}

Rules:
1. Prioritize setups aligned with EMA 50 trend and Stochastic confirmation (e.g., avoid buying if Stochastic is heavily Overbought unless strong breakout).
2. Return ONLY a valid JSON object with this exact structure (no markdown, no extra text):
{
  "dir": "BUY" or "SELL",
  "bias": "Short 3-5 word setup title (e.g. Bullish EMA50 + FVG)",
  "entry": number,
  "sl": number,
  "tp1": number,
  "tp2": number,
  "tp3": number,
  "rr": "1 : X.X",
  "caution": "2 short bullet points in Khmer language separated by <br> mentioning EMA 50 (${ema50}), Stochastic (%K:${stoch?.k}/%D:${stoch?.d}), and key risks"
}
`;

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${GEMINI_API_KEY}`;
    let aiData;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const aiRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        })
      });
      aiData = await aiRes.json();
      if (aiData.candidates) break;
      if (attempt < 3) await new Promise(r => setTimeout(r, 2500));
    }

    if (!aiData.candidates) throw new Error(aiData.error?.message || 'Gemini API Error');

    const plan = JSON.parse(aiData.candidates[0].content.parts[0].text);
    res.json({
      success: true,
      lastPrice,
      indicators: { ema50, stoch },
      plan
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AI Trading Backend running on http://localhost:${PORT}`));
