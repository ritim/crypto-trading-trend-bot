import dotenv from "dotenv";
// override: true 讓 .env 一定蓋過既有環境變數（例如 shell 全域 export 的 TELEGRAM_BOT_TOKEN），
// 避免 bot 誤用環境殘留 token 而與其他實例搶同一個 Telegram getUpdates 造成 409 Conflict。
dotenv.config({ override: true });
import { Telegraf } from "telegraf";
import WebSocket from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";
import https from "https";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, "..", "bot.log");

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map(a => typeof a === "object" ? JSON.stringify(a) : a).join(" ")}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + "\n"); } catch {}
}

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TELEGRAM_BOT_TOKEN) throw new Error("Missing TELEGRAM_BOT_TOKEN");

// 解析交易對列表
const SYMBOLS = (process.env.SYMBOLS || "BTCUSDT").split(",").map(s => s.trim().toUpperCase());
const DEFAULT_N = Number(process.env.DEFAULT_N || "8");
const WINDOW_SIZE = Number(process.env.WINDOW_SIZE || "30");
const COOLDOWN_MINUTES = Number(process.env.COOLDOWN_MINUTES || "5");
// 反 FOMO：警報觸發時若價格在滾動視窗內已變動超過此百分比，視為「已追高/追空」(LATE_SIGNAL)
// 防呆：非數字或非正數時退回預設 0.5，避免負數永遠觸發或 NaN 永遠不觸發
const LATE_SIGNAL_PCT_RAW = Number(process.env.LATE_SIGNAL_PCT || "0.5");
const LATE_SIGNAL_PCT = (Number.isFinite(LATE_SIGNAL_PCT_RAW) && LATE_SIGNAL_PCT_RAW > 0) ? LATE_SIGNAL_PCT_RAW : 0.5;
const PROXY_URL = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
const PRESET_CHAT_IDS = (process.env.PRESET_CHAT_IDS || "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean)
  .map(Number)
  .filter(n => Number.isFinite(n));

// 多時間框架分析設定
const ENABLE_MTF = process.env.ENABLE_MTF === "true";
const MTF_1M_THRESHOLD = Number(process.env.MTF_1M_THRESHOLD || "2.4");
const MTF_5M_THRESHOLD = Number(process.env.MTF_5M_THRESHOLD || "2.1");
const MTF_MIN_RESONANCE = Number(process.env.MTF_MIN_RESONANCE || "1");

// 絕對值門檻設定
const ENABLE_ABSOLUTE_FILTER = process.env.ENABLE_ABSOLUTE_FILTER === "true";
const MIN_VOLUME_1S = Number(process.env.MIN_VOLUME_1S || "0");
const MIN_VOLUME_1M = Number(process.env.MIN_VOLUME_1M || "0");
const MIN_VOLUME_5M = Number(process.env.MIN_VOLUME_5M || "0");

// 為每個交易對讀取專屬門檻（如果沒有設定則使用預設值）
const symbolThresholds = new Map();
function getSymbolThresholds(symbol) {
  if (symbolThresholds.has(symbol)) {
    return symbolThresholds.get(symbol);
  }

  const thresholds = {
    min1s: Number(process.env[`MIN_VOLUME_1S_${symbol}`] || MIN_VOLUME_1S),
    min1m: Number(process.env[`MIN_VOLUME_1M_${symbol}`] || MIN_VOLUME_1M),
    min5m: Number(process.env[`MIN_VOLUME_5M_${symbol}`] || MIN_VOLUME_5M)
  };

  symbolThresholds.set(symbol, thresholds);
  return thresholds;
}

// =====================
// 多交易對數據結構
// =====================
// 為每個交易對維護獨立的數據結構
const symbolData = new Map();

// 初始化交易對數據
function initSymbolData(symbol) {
  return {
    // 1秒框架
    qvWindow: [],
    lastSentSecond: -1,
    warmupComplete: false,
    lastPrice: 0,
    priceWindow: [],

    // 多時間框架
    qvWindow1m: [],
    accumulator1m: { startSecond: 0, volume: 0, count: 0 },
    qvWindow5m: [],
    accumulator5m: { startSecond: 0, volume: 0, count: 0 },
    mtfWarmupStage: "none",
    mtfStartTime: 0,

    // 冷卻機制（每個交易對獨立）
    lastAlertTime: 0
  };
}

// 初始化所有交易對
SYMBOLS.forEach(symbol => {
  symbolData.set(symbol, initSymbolData(symbol));
});

// chatConfig: chatId -> { n: number, enabled: boolean }
const chatConfig = new Map();
const COOLDOWN_MS = COOLDOWN_MINUTES * 60 * 1000;

function getChatCfg(chatId) {
  if (!chatConfig.has(chatId)) {
    chatConfig.set(chatId, { n: DEFAULT_N, enabled: true });
  }
  return chatConfig.get(chatId);
}

// 設定 Telegram Bot
const botOptions = {
  telegram: {
    apiRoot: "https://api.telegram.org",
    agent: PROXY_URL
      ? new HttpsProxyAgent(PROXY_URL)
      : new https.Agent({
          keepAlive: true,
          timeout: 30000,
          rejectUnauthorized: true
        }),
    timeout: 30000,
  }
};

if (PROXY_URL) {
  log(`[CONFIG] Using proxy: ${PROXY_URL}`);
} else {
  log(`[CONFIG] Using direct connection with extended timeout`);
}

if (ENABLE_ABSOLUTE_FILTER) {
  log(`[CONFIG] Absolute volume filter enabled (per-symbol thresholds):`);
  SYMBOLS.forEach(symbol => {
    const th = getSymbolThresholds(symbol);
    log(`[CONFIG]   ${symbol}: 1s>=${fmt(th.min1s)} 1m>=${fmt(th.min1m)} 5m>=${fmt(th.min5m)}`);
  });
} else {
  log(`[CONFIG] Absolute volume filter disabled`);
}

log(`[CONFIG] Monitoring symbols: ${SYMBOLS.join(", ")}`);

const bot = new Telegraf(TELEGRAM_BOT_TOKEN, botOptions);

bot.start((ctx) => {
  log(`[BOT] /start from chatId=${ctx.chat.id}`);
  const cfg = getChatCfg(ctx.chat.id);
  ctx.reply(
    `✅ 已加入廣播名單！\n` +
    `我會監控 Binance 現貨的 1s Quote Volume (USDT) 爆量。\n` +
    `監控交易對: ${SYMBOLS.join(", ")}\n` +
    `目前門檻 N=${cfg.n}（這一秒 >= 過去${WINDOW_SIZE}秒平均 × N 觸發）\n\n` +
    `📖 這不是致富按鈕，而是市場的望遠鏡\n` +
    `1️⃣ 它只告訴你「有人在動」，不保證「價格會漲」。它幫你省下盯盤時間，不替你做決定。\n` +
    `2️⃣ 現實預期：爆量警報只代表「波動開始」，不代表「必然上漲」。新手前三個月的目標是先學會「控制虧損」，而不是追求暴利。\n` +
    `3️⃣ 獲利靠「賠少賺多」：每筆先設好止損（預設賠錢上限），單筆虧損不超過總資金 2%。\n` +
    `4️⃣ 絕不因為收到警報就 FOMO（害怕錯過而衝動進場）。市場每天上萬次爆量，錯過這次還有下次；看不懂時，最好的操作是「不操作」。嚴禁使用槓桿（借錢放大倍數），那會讓你在學會走路前就先跌倒。\n\n` +
    `指令：\n` +
    `/status - 查看當前狀態\n` +
    `/set N - 設定門檻倍數（如 /set 5）\n` +
    `/enable - 啟用警報\n` +
    `/disable - 停用警報`
  );
});

bot.command("status", (ctx) => {
  const cfg = getChatCfg(ctx.chat.id);
  const statusText = SYMBOLS.map(symbol => {
    const data = symbolData.get(symbol);
    const stage = data.mtfWarmupStage === "5m" ? "✅ 全部就緒" :
                  data.mtfWarmupStage === "1m" ? "⏳ 1m就緒" :
                  data.warmupComplete ? "⏳ 1s就緒" : "⏳ 暖機中";
    return `${symbol}: ${stage}`;
  }).join("\n");

  ctx.reply(
    `📊 當前狀態\n` +
    `門檻倍數: ${cfg.n}x\n` +
    `警報狀態: ${cfg.enabled ? "✅ 啟用" : "❌ 停用"}\n` +
    `滾動視窗: ${WINDOW_SIZE}秒\n` +
    `冷卻時間: ${COOLDOWN_MINUTES}分鐘\n\n` +
    `交易對狀態:\n${statusText}`
  );
});

bot.command("set", (ctx) => {
  const args = ctx.message.text.split(" ");
  if (args.length < 2) {
    return ctx.reply("用法: /set N\n例如: /set 5");
  }
  const n = Number(args[1]);
  if (!Number.isFinite(n) || n <= 0) {
    return ctx.reply("❌ N 必須是正數");
  }
  const cfg = getChatCfg(ctx.chat.id);
  cfg.n = n;
  ctx.reply(`✅ 門檻已設為 ${n}x`);
  log(`[BOT] chatId=${ctx.chat.id} set N=${n}`);
});

bot.command("enable", (ctx) => {
  const cfg = getChatCfg(ctx.chat.id);
  cfg.enabled = true;
  ctx.reply(`✅ 警報已啟用`);
  log(`[BOT] chatId=${ctx.chat.id} enabled`);
});

bot.command("disable", (ctx) => {
  const cfg = getChatCfg(ctx.chat.id);
  cfg.enabled = false;
  ctx.reply(`🔕 警報已停用`);
  log(`[BOT] chatId=${ctx.chat.id} disabled`);
});

function safeNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function fmt(n) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(2) + "K";
  return n.toFixed(2);
}

// 格式化交易對名稱顯示
function formatSymbol(symbol) {
  // BTCUSDT -> BTC/USDT
  const match = symbol.match(/^(.+)USDT$/);
  return match ? `${match[1]}/USDT` : symbol;
}

// -------- Multi-Timeframe Functions --------
function detectResonance(ratio1s, ratio1m, ratio5m, minN, nowQv, current1m, current5m, mtfWarmupStage, thresholds) {
  if (!ENABLE_MTF) {
    const passes1s = !ENABLE_ABSOLUTE_FILTER || nowQv >= thresholds.min1s;
    return {
      level: "single",
      emoji: "⚠️",
      count: passes1s ? 1 : 0,
      signals: { '1s': passes1s, '1m': false, '5m': false },
      ratios: { '1s': ratio1s, '1m': ratio1m, '5m': ratio5m }
    };
  }

  const signals = {
    '1s': ratio1s >= minN && (!ENABLE_ABSOLUTE_FILTER || nowQv >= thresholds.min1s),
    '1m': mtfWarmupStage !== "none" && ratio1m >= MTF_1M_THRESHOLD && (!ENABLE_ABSOLUTE_FILTER || current1m >= thresholds.min1m),
    '5m': mtfWarmupStage === "5m" && ratio5m >= MTF_5M_THRESHOLD && (!ENABLE_ABSOLUTE_FILTER || current5m >= thresholds.min5m)
  };

  const resonanceCount = Object.values(signals).filter(Boolean).length;

  let level = "weak";
  let emoji = "🟢";

  if (resonanceCount === 1) {
    level = "weak";
    emoji = "🟢";
  } else if (resonanceCount === 2) {
    level = "medium";
    emoji = "🟡";
  } else if (resonanceCount >= 3) {
    level = "strong";
    emoji = "🔴";
  }

  return {
    level,
    emoji,
    count: resonanceCount,
    signals,
    ratios: { '1s': ratio1s, '1m': ratio1m, '5m': ratio5m }
  };
}

// -------- WS connection --------
const wsConnections = new Map();
const wsHeartbeats = new Map();
const backoffMs = new Map();
const MAX_BACKOFF_MS = 30000;
const WS_PING_INTERVAL_MS = 30000;
const WS_PONG_TIMEOUT_MS = 10000;

function connectWs(symbol) {
  const lowerSymbol = symbol.toLowerCase();
  const wsUrl = `wss://stream.binance.com:9443/ws/${lowerSymbol}@kline_1s`;
  const data = symbolData.get(symbol);

  const ws = new WebSocket(wsUrl);
  wsConnections.set(symbol, ws);

  // 清除舊的心跳計時器
  const oldHb = wsHeartbeats.get(symbol);
  if (oldHb) { clearInterval(oldHb.pingTimer); clearTimeout(oldHb.pongTimer); }

  ws.on("open", () => {
    log(`[WS] ${symbol} connected`);
    backoffMs.set(symbol, 1000);

    // 設置心跳 ping
    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
        const pongTimer = setTimeout(() => {
          log(`[WS] ${symbol} pong timeout, closing...`);
          try { ws.terminate(); } catch {}
        }, WS_PONG_TIMEOUT_MS);
        wsHeartbeats.set(symbol, { pingTimer, pongTimer });
      }
    }, WS_PING_INTERVAL_MS);
    wsHeartbeats.set(symbol, { pingTimer, pongTimer: null });
  });

  ws.on("pong", () => {
    const hb = wsHeartbeats.get(symbol);
    if (hb?.pongTimer) { clearTimeout(hb.pongTimer); hb.pongTimer = null; }
  });

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (!msg.e || msg.e !== "kline") return;

      const k = msg.k;
      if (!k || !k.x) return;

      const closeTime = safeNum(k.T);
      const secondKey = Math.floor(closeTime / 1000);

      const nowQv = safeNum(k.q);
      const takerBuyQv = safeNum(k.Q);  // 主動買入成交額（USDT）
      const closePrice = safeNum(k.c);
      const openPrice = safeNum(k.o);
      const baseVol = safeNum(k.v);

      // 加入滾動視窗
      data.qvWindow.push(nowQv);
      if (data.qvWindow.length > WINDOW_SIZE) data.qvWindow.shift();

      // 追蹤價格變化
      data.priceWindow.push(closePrice);
      if (data.priceWindow.length > WINDOW_SIZE) data.priceWindow.shift();

      // 價格變化：與30秒前比較（而非前1秒，避免永遠顯示0%）
      const windowStartPrice = data.priceWindow.length > 1 ? data.priceWindow[0] : closePrice;
      const priceChange = windowStartPrice > 0 ? ((closePrice - windowStartPrice) / windowStartPrice) * 100 : 0;
      data.lastPrice = closePrice;

      // 判斷K線類型
      const candleType = closePrice > openPrice ? "🟢" : closePrice < openPrice ? "🔴" : "⚪";
      const candleSize = Math.abs(closePrice - openPrice);
      const candleSizePercent = openPrice > 0 ? (candleSize / openPrice) * 100 : 0;
      const isBigCandle = candleSizePercent > 0.05;

      // ===== 多時間框架累積邏輯 =====
      if (ENABLE_MTF) {
        if (data.mtfStartTime === 0) {
          data.mtfStartTime = secondKey;
          data.accumulator1m.startSecond = secondKey;
          data.accumulator5m.startSecond = secondKey;
        }

        // 累積 1 分鐘數據
        data.accumulator1m.volume += nowQv;
        data.accumulator1m.count++;

        const elapsed1m = secondKey - data.accumulator1m.startSecond;
        if (elapsed1m >= 60) {
          data.qvWindow1m.push(data.accumulator1m.volume);
          if (data.qvWindow1m.length > 30) data.qvWindow1m.shift();

          data.accumulator1m = {
            startSecond: secondKey,
            volume: 0,
            count: 0
          };

          if (data.qvWindow1m.length >= 2 && data.mtfWarmupStage === "none") {
            data.mtfWarmupStage = "1m";
            log(`[MTF] ${symbol} 1-minute timeframe ready (${data.qvWindow1m.length} bars)`);
          }
        }

        // 累積 5 分鐘數據
        data.accumulator5m.volume += nowQv;
        data.accumulator5m.count++;

        const elapsed5m = secondKey - data.accumulator5m.startSecond;
        if (elapsed5m >= 300) {
          data.qvWindow5m.push(data.accumulator5m.volume);
          if (data.qvWindow5m.length > 30) data.qvWindow5m.shift();

          data.accumulator5m = {
            startSecond: secondKey,
            volume: 0,
            count: 0
          };

          if (data.qvWindow5m.length >= 2 && data.mtfWarmupStage === "1m") {
            data.mtfWarmupStage = "5m";
            log(`[MTF] ${symbol} 5-minute timeframe ready (${data.qvWindow5m.length} bars)`);
          }
        }
      }

      // 暖機期：累積中
      if (data.qvWindow.length < WINDOW_SIZE) {
        if (data.qvWindow.length === 1) {
          log(`[WARMUP] ${symbol} Started: collecting ${WINDOW_SIZE} seconds of data...`);
        } else if (data.qvWindow.length === WINDOW_SIZE - 1) {
          log(`[WARMUP] ${symbol} Almost done: ${data.qvWindow.length}/${WINDOW_SIZE}`);
        }
        return;
      }

      // 暖機完成
      if (data.qvWindow.length === WINDOW_SIZE && !data.warmupComplete) {
        log(`[WARMUP] ${symbol} ✅ Complete! Now monitoring for volume spikes...`);
        data.warmupComplete = true;
      }

      const avg = data.qvWindow.slice(0, -1).reduce((a, b) => a + b, 0) / (data.qvWindow.length - 1);
      if (avg <= 0) return;

      const ratio = nowQv / avg;

      // ===== 多時間框架比率計算 =====
      let ratio1m = 0;
      let ratio5m = 0;
      let avg1m = 0;
      let avg5m = 0;
      let current1m = 0;
      let current5m = 0;

      if (ENABLE_MTF && data.qvWindow1m.length >= 2) {
        const last1mBars = data.qvWindow1m.slice(0, -1);
        avg1m = last1mBars.reduce((a, b) => a + b, 0) / last1mBars.length;
        current1m = data.accumulator1m.volume;
        ratio1m = avg1m > 0 ? current1m / avg1m : 0;
      }

      if (ENABLE_MTF && data.qvWindow5m.length >= 2) {
        const last5mBars = data.qvWindow5m.slice(0, -1);
        avg5m = last5mBars.reduce((a, b) => a + b, 0) / last5mBars.length;
        current5m = data.accumulator5m.volume;
        ratio5m = avg5m > 0 ? current5m / avg5m : 0;
      }

      let minN = Infinity;
      for (const cfg of chatConfig.values()) {
        if (cfg.enabled && cfg.n < minN) minN = cfg.n;
      }

      // 獲取該交易對的專屬門檻
      const thresholds = getSymbolThresholds(symbol);
      const resonance = detectResonance(ratio, ratio1m, ratio5m, minN, nowQv, current1m, current5m, data.mtfWarmupStage, thresholds);

      const canSend = data.lastSentSecond !== secondKey;
      const now = Date.now();
      const inCooldown = (now - data.lastAlertTime) < COOLDOWN_MS;
      const meetsResonanceReq = resonance.count >= MTF_MIN_RESONANCE;

      if (canSend && ratio >= minN && !inCooldown && meetsResonanceReq) {
        const utcTime = new Date(closeTime).toISOString().slice(0,19).replace("T"," ");

        // 使用相對倍數分級（ratio 相對於 N 的比例）
        const relativeRatio = ratio / minN;
        let alertTitle = "";
        if (resonance.level === "strong") {
          alertTitle = `${resonance.emoji} ${formatSymbol(symbol)} 多時間框架共振 (強信號)`;
        } else if (resonance.level === "medium") {
          alertTitle = `${resonance.emoji} ${formatSymbol(symbol)} 雙時間框架確認 (中等信號)`;
        } else {
          let alertLevel = "中等";
          let alertEmoji = "⚠️";
          if (relativeRatio >= 3) {
            alertLevel = "極端";
            alertEmoji = "🚨";
          } else if (relativeRatio >= 1.5) {
            alertLevel = "高";
            alertEmoji = "🔥";
          }
          alertTitle = `${alertEmoji} ${formatSymbol(symbol)} 交易量爆發 (${alertLevel} ${ratio.toFixed(1)}x)`;
        }

        const candleDesc = isBigCandle
          ? (closePrice > openPrice ? "大陽線" : "大陰線")
          : (closePrice > openPrice ? "小陽線" : closePrice < openPrice ? "小陰線" : "十字線");

        const priceDirection = priceChange > 0 ? "↗️" : priceChange < 0 ? "↘️" : "→";

        let mtfInfo = "";
        if (ENABLE_MTF) {
          mtfInfo = `\n📊 多時間框架分析:\n`;
          mtfInfo += `┌─ 1秒框架 ─────────┐\n`;
          mtfInfo += `│ 倍數: ${ratio.toFixed(2)}x ${resonance.signals['1s'] ? '🔥' : '○'}\n`;
          mtfInfo += `│ 當前: ${fmt(nowQv)}\n`;
          mtfInfo += `│ 均值: ${fmt(avg)}\n`;
          mtfInfo += `└────────────────┘\n`;

          if (data.mtfWarmupStage !== "none" && data.qvWindow1m.length >= 2) {
            mtfInfo += `┌─ 1分鐘框架 ────────┐\n`;
            mtfInfo += `│ 倍數: ${ratio1m.toFixed(2)}x ${resonance.signals['1m'] ? '🔥' : '○'}\n`;
            mtfInfo += `│ 當前: ${fmt(current1m)}\n`;
            mtfInfo += `│ 均值: ${fmt(avg1m)}\n`;
            mtfInfo += `└────────────────┘\n`;
          }

          if (data.mtfWarmupStage === "5m" && data.qvWindow5m.length >= 2) {
            mtfInfo += `┌─ 5分鐘框架 ────────┐\n`;
            mtfInfo += `│ 倍數: ${ratio5m.toFixed(2)}x ${resonance.signals['5m'] ? '🔥' : '○'}\n`;
            mtfInfo += `│ 當前: ${fmt(current5m)}\n`;
            mtfInfo += `│ 均值: ${fmt(avg5m)}\n`;
            mtfInfo += `└────────────────┘\n`;
          }

          mtfInfo += `🎯 共振等級: ${'⭐'.repeat(resonance.count)} (${resonance.count}/${ENABLE_MTF ? 3 : 1})\n`;
        }

        // ===== 買賣壓力分析 =====
        const buyRatio = nowQv > 0 ? (takerBuyQv / nowQv) * 100 : 50;
        const sellRatio = 100 - buyRatio;
        const isBuyDominant = buyRatio >= 60;
        const isSellDominant = sellRatio >= 60;
        const isBalanced = buyRatio > 40 && buyRatio < 60;

        // 壓力條顯示
        const buyBars = Math.round(buyRatio / 10);
        const sellBars = 10 - buyBars;
        const pressureBar = `${'🟩'.repeat(buyBars)}${'🟥'.repeat(sellBars)}`;

        let pressureLabel = "均衡";
        if (buyRatio >= 70) pressureLabel = "強力買入";
        else if (buyRatio >= 60) pressureLabel = "買方主導";
        else if (sellRatio >= 70) pressureLabel = "強力賣出";
        else if (sellRatio >= 60) pressureLabel = "賣方主導";

        // ===== 方向性建議 =====
        let suggestion = "";
        if (resonance.level === "strong" && isBuyDominant) {
          suggestion = "\n\n💡 建議: 多框架共振 + 買壓強勢，突破可能性高，考慮順勢做多";
        } else if (resonance.level === "strong" && isSellDominant) {
          suggestion = "\n\n💡 建議: 多框架共振 + 賣壓強勢，跌破可能性高，注意止損";
        } else if (resonance.level === "strong") {
          suggestion = "\n\n💡 建議: 多框架共振但方向不明，等待明確突破方向";
        } else if (isBuyDominant && priceChange > 0.05 && isBigCandle) {
          suggestion = "\n\n💡 建議: 買方積極吃貨 + 價格上漲，短線偏多";
        } else if (isSellDominant && priceChange < -0.05 && isBigCandle) {
          suggestion = "\n\n💡 建議: 賣方積極出貨 + 價格下跌，短線偏空，注意風險";
        } else if (isBuyDominant && priceChange < -0.05) {
          suggestion = "\n\n💡 建議: 買方承接但價格仍跌，可能是抄底資金，觀察是否止穩";
        } else if (isSellDominant && priceChange > 0.05) {
          suggestion = "\n\n💡 建議: 賣方出貨但價格仍漲，可能是誘多出貨，謹慎追高";
        } else if (relativeRatio >= 3) {
          suggestion = "\n\n💡 建議: 極端爆量，波動劇烈，不建議追單，等回穩再判斷";
        } else if (isBalanced) {
          suggestion = "\n\n💡 建議: 多空交戰中，方向不明確，建議觀望等待";
        }

        suggestion += "\n\n⚠️ 以上僅供參考，不構成投資建議。請自行評估風險。";

        // ===== 反 FOMO：已追高/追空 (LATE_SIGNAL) 偵測 =====
        // 警報觸發時，價格在滾動視窗內可能已經拉升/下殺一段，此時進場屬於追高/追空
        const isLateSignal = Math.abs(priceChange) >= LATE_SIGNAL_PCT;
        const lateDir = priceChange >= 0 ? "已急漲" : "已急跌";
        const fomoTag = isLateSignal
          ? `\n⛔ 警惕追單 (LATE_SIGNAL)：價格在${WINDOW_SIZE}秒內${lateDir} ${priceChange >= 0 ? '+' : ''}${priceChange.toFixed(2)}%，最佳進場價可能已過。與其冒險追單，不如等下一次冷靜後的機會。\n`
          : "";

        const text =
          `${alertTitle}\n` +
          fomoTag +
          (ENABLE_MTF ? mtfInfo :
            `📊 交易量信息:\n` +
            `${WINDOW_SIZE}秒平均: ${fmt(avg)} USDT\n` +
            `當前成交額: ${fmt(nowQv)} USDT\n` +
            `基礎成交量: ${fmt(baseVol)} ${symbol.replace('USDT', '')}\n` +
            `爆量倍數: ${ratio.toFixed(2)}x\n\n`
          ) +
          `💰 價格信息:\n` +
          `當前價格: $${closePrice.toLocaleString()}\n` +
          `${WINDOW_SIZE}秒變化: ${priceChange >= 0 ? '+' : ''}${priceChange.toFixed(3)}% ${priceDirection}\n` +
          `K線特徵: ${candleDesc} ${candleType}\n\n` +
          `📈 買賣壓力:\n` +
          `${pressureBar}\n` +
          `買入: ${buyRatio.toFixed(1)}% | 賣出: ${sellRatio.toFixed(1)}% → ${pressureLabel}\n\n` +
          `⏰ 時間: ${utcTime} UTC` +
          suggestion;

        const mtfLog = ENABLE_MTF ? ` | MTF: 1s=${ratio.toFixed(2)}x 1m=${ratio1m.toFixed(2)}x 5m=${ratio5m.toFixed(2)}x | resonance=${resonance.level}(${resonance.count})` : '';
        log(`[ALERT] ${symbol} ratio=${ratio.toFixed(2)}x >= minN=${minN} | price=${closePrice} | change=${priceChange.toFixed(2)}%${isLateSignal ? ' | LATE_SIGNAL' : ''}${mtfLog} | sending to ${chatConfig.size} chats`);

        const tasks = [];
        for (const [chatId, cfg] of chatConfig.entries()) {
          if (!cfg.enabled) continue;
          if (ratio >= cfg.n) {
            tasks.push(
              bot.telegram.sendMessage(chatId, text, { disable_web_page_preview: true })
                .then(() => log(`[SENT] ${symbol} chatId=${chatId} OK`))
                .catch(err => log(`[SEND_ERR] ${symbol} chatId=${chatId}`, err.message))
            );
          }
        }
        Promise.allSettled(tasks);
        data.lastSentSecond = secondKey;
        data.lastAlertTime = now;
      }
    } catch (err) {
      log(`[WS_PARSE_ERR] ${symbol}`, err?.message || err);
    }
  });

  ws.on("close", () => {
    // 清除心跳計時器
    const hb = wsHeartbeats.get(symbol);
    if (hb) { clearInterval(hb.pingTimer); clearTimeout(hb.pongTimer); }

    const currentBackoff = backoffMs.get(symbol) || 1000;
    log(`[WS] ${symbol} close. reconnect in ${currentBackoff}ms`);
    setTimeout(() => connectWs(symbol), currentBackoff);
    backoffMs.set(symbol, Math.min(currentBackoff * 2, MAX_BACKOFF_MS));
  });

  ws.on("error", (err) => {
    log(`[WS] ${symbol} error`, err?.message || err);
    try { ws.close(); } catch {}
  });
}

// -------- main --------
async function main() {
  // 預設訂閱（從 PRESET_CHAT_IDS 環境變數載入）
  PRESET_CHAT_IDS.forEach(chatId => {
    getChatCfg(chatId);
    log(`[BOT] pre-registered chatId=${chatId}`);
  });

  // Telegram bot 和 WS 並行啟動
  bot.launch({ dropPendingUpdates: true })
    .then(() => log("[BOT] Telegram polling started."))
    .catch(err => log("[BOT] launch error:", err?.message || err));

  // 立即開始 WS 連接（不等 Telegram）
  SYMBOLS.forEach(symbol => {
    log(`[BOT] Monitoring ${formatSymbol(symbol)} 1s kline.`);
    connectWs(symbol);
  });

  function shutdown(signal) {
    log(`[BOT] Shutting down (${signal})...`);
    wsHeartbeats.forEach((hb) => { clearInterval(hb.pingTimer); clearTimeout(hb.pongTimer); });
    wsConnections.forEach((ws, symbol) => {
      try { ws.close(); log(`[WS] ${symbol} closed`); } catch {}
    });
    bot.stop(signal);
  }
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch(err => {
  log(`Fatal: ${err?.stack || err}`);
  process.exit(1);
});
