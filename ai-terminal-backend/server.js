const express = require('express');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TWELVEDATA_API_KEY = process.env.TWELVEDATA_API_KEY;

// ១. មុខងារទាញទិន្នន័យទៀន (OHLC) ពិតប្រាកដ
async function fetchCandles(symbol, tf) {
  // បើជា BTCUSD ទាញពី Binance (ឥតគិតថ្លៃ មិនបាច់ប្រើ API Key)
  if (symbol === 'BTCUSD') {
    const tfMap = { '5': '5m', '15': '15m', '60': '1h', '240': '4h', 'D': '1d' };
    const interval = tfMap[tf] || '15m';
    const url = `https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=${interval}&limit=30`;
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

  // បើជា XAUUSD ឬ Forex ទាញពី Twelve Data API
  const tdSymbol = symbol === 'XAUUSD' ? 'XAU/USD' : `${symbol.slice(0,3)}/${symbol.slice(3)}`;
  const tfMap = { '5': '5min', '15': '15min', '60': '1h', '240': '4h', 'D': '1day' };
  const interval = tfMap[tf] || '15min';
  const url = `https://api.twelvedata.com/time_series?symbol=${tdSymbol}&interval=${interval}&outputsize=30&apikey=${TWELVEDATA_API_KEY}`;
  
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

// ២. Endpoint សម្រាប់ Frontend ហៅមកវិភាគ
app.post('/api/analyze', async (req, res) => {
  try {
    const { symbol, timeframe } = req.body;
    const candles = await fetchCandles(symbol, timeframe);
    const lastPrice = candles[candles.length - 1].close;

    const prompt = `
You are an expert institutional trader specializing in Price Action, Smart Money Concepts (FVG, Liquidity, Structure), and Risk Management.
Analyze the following last 30 OHLC candles for ${symbol} on timeframe ${timeframe} (Current Price: ${lastPrice}):
${JSON.stringify(candles)}

Return ONLY a valid JSON object with this exact structure (no markdown, no extra text):
{
  "dir": "BUY" or "SELL",
  "bias": "Short 3-5 word setup title (e.g. Bullish FVG Retest)",
  "entry": number,
  "sl": number,
  "tp1": number,
  "tp2": number,
  "tp3": number,
  "rr": "1 : X.X",
  "caution": "2 short bullet points in Khmer language separated by <br> explaining key risks or confirmation needed"
}
`;

    // ជំនួសផ្នែក fetch(geminiUrl, ...) ក្នុង server.js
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
      if (aiData.candidates) break; // បើជោគជ័យ ឈប់ Loop ភ្លាម
      if (attempt < 3) await new Promise(r => setTimeout(r, 2500)); // រង់ចាំ 2.5 វិនាទី រួចសាកម្ដងទៀត
    }

    if (!aiData.candidates) throw new Error(aiData.error?.message || 'Gemini API Error');

    const plan = JSON.parse(aiData.candidates[0].content.parts[0].text);
    res.json({ success: true, lastPrice, plan });

  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AI Trading Backend running on http://localhost:${PORT}`));
