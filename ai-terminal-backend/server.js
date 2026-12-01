const express = require('express');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TWELVEDATA_API_KEY = process.env.TWELVEDATA_API_KEY;

// ១. មុខងារទាញទិន្នន័យទៀន (OHLC) ពី Backend
async function fetchCandles(symbol, tf, limit = 250) {
  if (symbol === 'BTCUSD' || symbol === 'ETHUSD') {
    const binSym = symbol === 'BTCUSD' ? 'BTCUSDT' : 'ETHUSDT';
    const tfMap = { '5': '5m', '15': '15m', '60': '1h', '240': '4h', 'D': '1d' };
    const url = `https://api.binance.com/api/v3/klines?symbol=${binSym}&interval=${tfMap[tf] || '15m'}&limit=${limit}`;
    const res = await fetch(url);
    const data = await res.json();
    return data.map(c => ({
      time: Math.floor(c[0] / 1000),
      open: parseFloat(c[1]), high: parseFloat(c[2]), low: parseFloat(c[3]), close: parseFloat(c[4])
    }));
  }

  const tdSymbol = symbol === 'XAUUSD' ? 'XAU/USD' : `${symbol.slice(0, 3)}/${symbol.slice(3)}`;
  const tfMap = { '5': '5min', '15': '15min', '60': '1h', '240': '4h', 'D': '1day' };
  const url = `https://api.twelvedata.com/time_series?symbol=${tdSymbol}&interval=${tfMap[tf] || '15min'}&outputsize=${limit}&apikey=${TWELVEDATA_API_KEY}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!data.values) throw new Error(data.message || 'មិនអាចទាញទិន្នន័យ TwelveData បានទេ');

  return data.values.reverse().map(c => {
    const iso = c.datetime.includes(' ') ? c.datetime.replace(' ', 'T') + 'Z' : c.datetime + 'T00:00:00Z';
    return {
      time: Math.floor(new Date(iso).getTime() / 1000),
      open: parseFloat(c.open), high: parseFloat(c.high), low: parseFloat(c.low), close: parseFloat(c.close)
    };
  });
}

// ២. រូបមន្តគណិតវិទ្យា (EMA, RSI, Stochastic, ATR)
function calcEMA(candles, period) {
  if (candles.length < period) return null;
  const k = 2 / (period + 1);
  let ema = candles.slice(0, period).reduce((s, c) => s + c.close, 0) / period;
  for (let i = period; i < candles.length; i++) ema = candles[i].close * k + ema * (1 - k);
  return ema;
}

function calcRSI(candles, period = 14) {
  let gains = 0, losses = 0, rsi = 50;
  for (let i = 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (i <= period) {
      if (diff > 0) gains += diff; else losses -= diff;
      if (i === period) {
        const rs = losses === 0 ? 100 : (gains / period) / (losses / period);
        rsi = 100 - (100 / (1 + rs));
      }
    } else {
      const avgGain = ((gains / period) * (period - 1) + (diff > 0 ? diff : 0)) / period;
      const avgLoss = ((losses / period) * (period - 1) + (diff < 0 ? -diff : 0)) / period;
      gains = avgGain * period; losses = avgLoss * period;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      rsi = 100 - (100 / (1 + rs));
    }
  }
  return rsi;
}

function calcStoch(candles, kLen = 14, smoothK = 3, dLen = 3) {
  const rawK = [];
  for (let i = kLen - 1; i < candles.length; i++) {
    const slice = candles.slice(i - kLen + 1, i + 1);
    const hh = Math.max(...slice.map(c => c.high));
    const ll = Math.min(...slice.map(c => c.low));
    rawK.push(hh === ll ? 50 : ((candles[i].close - ll) / (hh - ll)) * 100);
  }
  const kLine = [];
  for (let i = smoothK - 1; i < rawK.length; i++) {
    kLine.push(rawK.slice(i - smoothK + 1, i + 1).reduce((a, b) => a + b, 0) / smoothK);
  }
  const dLine = [];
  for (let i = dLen - 1; i < kLine.length; i++) {
    dLine.push(kLine.slice(i - dLen + 1, i + 1).reduce((a, b) => a + b, 0) / dLen);
  }
  return { k: kLine[kLine.length - 1] || 50, d: dLine[dLine.length - 1] || 50 };
}

function calcATR(candles, period = 14) {
  const tr = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  return tr.slice(-period).reduce((a, b) => a + b, 0) / period;
}

// ៣. Endpoint: Auto Indicator + បញ្ជូនទៀនមកគូសលើ Algo Chart
app.post('/api/quant', async (req, res) => {
  try {
    const { symbol, timeframe } = req.body;
    const candles = await fetchCandles(symbol, timeframe, 250);
    const last = candles[candles.length - 1];
    const ema50 = calcEMA(candles, 50) || last.close;
    const ema200 = calcEMA(candles, 200) || ema50;
    const rsi = calcRSI(candles, 14);
    const stoch = calcStoch(candles, 14, 3, 3);
    const atr = calcATR(candles, 14);

    let fvgSignal = null;
    for (let i = candles.length - 5; i < candles.length; i++) {
      const c = candles[i], prev = candles[i - 1], c2 = candles[i - 2];
      if (c.low > c2.high && prev.close > prev.open) fvgSignal = 'Bullish FVG';
      else if (c.high < c2.low && prev.close < prev.open) fvgSignal = 'Bearish FVG';
    }

    let bullScore = 0, bearScore = 0;
    if (last.close > ema50) bullScore += 25; else bearScore += 25;
    if (ema50 > ema200) bullScore += 20; else bearScore += 20;
    if (stoch.k > stoch.d && stoch.k < 75) bullScore += 25;
    if (stoch.k < stoch.d && stoch.k > 25) bearScore += 25;
    if (rsi > 50 && rsi < 72) bullScore += 15;
    if (rsi < 50 && rsi > 28) bearScore += 15;
    if (fvgSignal === 'Bullish FVG') bullScore += 15;
    if (fvgSignal === 'Bearish FVG') bearScore += 15;

    const dir = bullScore >= bearScore ? 'BUY' : 'SELL';
    const score = Math.max(bullScore, bearScore);
    const riskDist = atr * 1.5;
    const entry = last.close;

    res.json({
      success: true,
      candles,
      indicators: { ema50, ema200, rsi, stoch, atr, fvgSignal },
      plan: {
        dir, score,
        bias: fvgSignal ? `${fvgSignal} + Quant` : (dir === 'BUY' ? 'Bullish Quant Alignment' : 'Bearish Quant Alignment'),
        entry,
        sl: dir === 'BUY' ? entry - riskDist : entry + riskDist,
        tp1: dir === 'BUY' ? entry + riskDist * 1.5 : entry - riskDist * 1.5,
        tp2: dir === 'BUY' ? entry + riskDist * 2.5 : entry - riskDist * 2.5,
        tp3: dir === 'BUY' ? entry + riskDist * 4.0 : entry - riskDist * 4.0
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ៤. Endpoint: Gemini AI Analysis
app.post('/api/analyze', async (req, res) => {
  try {
    const { symbol, timeframe } = req.body;
    const candles = await fetchCandles(symbol, timeframe, 100);
    const lastPrice = candles[candles.length - 1].close;
    const ema50 = calcEMA(candles, 50);
    const stoch = calcStoch(candles, 14, 3, 3);
    const recentCandles = candles.slice(-30);

    const prompt = `
You are an expert institutional trader specializing in Smart Money Concepts (FVG, Liquidity), EMA 50, and Stochastic (14,3,3).
Analyze ${symbol} on timeframe ${timeframe}:
- Current Price: ${lastPrice}
- EMA 50: ${ema50?.toFixed(4)}
- Stochastic: %K=${stoch.k.toFixed(1)}, %D=${stoch.d.toFixed(1)}
- Last 30 OHLC Candles: ${JSON.stringify(recentCandles)}

Return ONLY valid JSON:
{
  "dir": "BUY" or "SELL",
  "bias": "Short 3-5 word setup title",
  "entry": number,
  "sl": number,
  "tp1": number,
  "tp2": number,
  "tp3": number,
  "caution": "2 short bullet points in Khmer separated by <br>"
}`;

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
    res.json({ success: true, lastPrice, plan });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Backend running on port ${PORT}`));
