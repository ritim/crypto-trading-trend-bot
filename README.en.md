<p align="center">
  <img src="docs/logo.jpg" alt="crypto-trading-trend-bot mascot: Pink (粉圓) 🫧" width="180"/>
</p>

<h1 align="center">Crypto-Trading-Trend-Bot</h1>
<p align="center">
  <b>Real-time Binance spot volume-spike alert Telegram bot</b><br/>
  <sub>Mascot: Pink (粉圓) 🫧 — with the keen instinct of a pup watching bubbles, it honestly flags every market "bubble" so you can stay calm and seize the moment</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg?logo=node.js&logoColor=white" alt="Node.js >= 18"/>
  <img src="https://img.shields.io/badge/Telegraf-4.x-26A5E4.svg?logo=telegram&logoColor=white" alt="Telegraf 4.x"/>
  <img src="https://img.shields.io/badge/Binance-WebSocket-F0B90B.svg?logo=binance&logoColor=white" alt="Binance WebSocket"/>
  <a href="#license"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"/></a>
</p>

<p align="center"><a href="README.md">正體中文</a> | <b>English</b></p>

Monitors sudden trading-volume surges on Binance spot pairs in real time and pushes alerts via Telegram. Just like Pink watching every bubble that pops up, this bot notifies you the instant the market "bubbles" (a volume spike). But it will also tell you honestly: **this is a telescope for the market, not a get-rich button.**

## Features

- **1-second real-time monitoring** — receives 1-second kline data via Binance WebSocket to detect instantaneous volume spikes
- **Multi-pair support** — monitors multiple USDT pairs at once (default: BTC, ETH, SOL)
- **Multi-timeframe analysis (MTF)** — cross-validates across 1s / 1m / 5m frames to identify resonance signals
- **Smart filtering** — dual filtering with a multiplier threshold + an absolute-value threshold to reduce noisy alerts
- **Cooldown mechanism** — avoids repeated alerts for the same pair within a short window
- **Alert grading** — automatically graded by spike strength (Medium / High / Extreme)
- **Price analysis** — shows price movement direction and candle characteristics within a 30-second window
- **Persistent logging** — all logs are also written to `bot.log` for later review
- **Auto-reconnect** — automatic WebSocket reconnection (exponential backoff) with built-in heartbeat detection

## Requirements

- [Node.js](https://nodejs.org/) v18 or above
- A [Telegram Bot Token](https://core.telegram.org/bots#how-do-i-create-a-bot) (created via [@BotFather](https://t.me/BotFather))

## Quick Start

### 1. Install

```bash
git clone <repo-url>
cd crypto-trading-trend-bot
npm install
```

### 2. Configure environment variables

Copy the example config and edit it:

```bash
cp .env.example .env
```

Edit `.env` and fill in your Telegram Bot Token:

```env
TELEGRAM_BOT_TOKEN=your_bot_token
```

### 3. Start

```bash
npm start
```

Once started, send `/start` to your bot on Telegram to begin receiving alerts.

## Telegram Commands

| Command | Description |
|---------|-------------|
| `/start` | Join the alert broadcast list and show the welcome message |
| `/status` | View current settings and the status of each pair |
| `/set N` | Set your personal multiplier threshold (e.g. `/set 10`) |
| `/enable` | Enable alert notifications |
| `/disable` | Pause alert notifications |

## ⚠️ Read First: This is a telescope for the market, not a get-rich button

> If you are a beginner who wants to get into crypto, **please read this section before using it.**

1. **It only tells you "someone is moving," not that "the price will go up"** — it saves you from staring at charts; it does not make decisions for you. A volume spike is an "event signal," not a "direction signal."
2. **Realistic expectations**: a volume-spike alert only means "volatility is starting," not that a rise is guaranteed (the short-term directional accuracy after a spike is usually only **45–55%**). A stable monthly return of 5–10% is already top-tier for professional traders; **for your first three months, the goal is to learn to "control losses," not to chase big profits.**
3. **Profit comes from "lose small, win big,"** not from being right every time: set a stop-loss (your preset loss ceiling) before each trade, risk no more than **2%** of total capital per trade, and never touch leverage (borrowing to amplify your position size).
4. **Never act on FOMO (fear of missing out, i.e. impulsively entering) just because you got an alert**: the market spikes tens of thousands of times a day — miss this one and there will be another. When you can't read the current move, the best move is "no move."

> The correct positioning of this tool is **an aid for learning and observing the market's pulse**, not a trading system. It has no entry / exit / stop-loss / position-sizing rules — and those are what truly determine your P&L. You have to supply them yourself.

## Core Concept: What is a "volume spike"?

> If you are a trading beginner, this section helps you understand what this bot does.

### One-sentence explanation

**This bot tells you: a coin's trading volume in this single second is several times higher than its recent normal level.**

### An everyday-life analogy

You sell fruit at a market stall. Normally about 3 customers come per minute.

Suddenly one minute brings **24 customers** — clearly abnormal. Maybe the neighboring stall closed, or someone recommended you on social media.

The bot does exactly the same thing:

| Step | Market-stall version | Bot version |
|------|----------------------|-------------|
| 1 | Record how many customers came each minute over the last 30 minutes | Record the traded value each second over the last 30 seconds |
| 2 | Compute the average: "normally about 3 people/min" | Compute the average: "normally about 50K USDT/sec" |
| 3 | This minute got 24 people — 8× the usual! | This second traded 400K — 8× the usual! |
| 4 | Quickly call the boss over to help | Quickly push a Telegram alert |

### What is a "rolling window"?

The rolling window is the bot's **short-term memory** — it only looks at the last 30 seconds of data to judge the "normal level."

**Why not just set a fixed number?** For example "notify me when volume exceeds 500K":

- **Daytime**: BTC's normal volume is already 200K/sec, so 500K is only slightly more — not abnormal
- **Late night**: normal volume is only 30K/sec, so 100K is already a big deal, yet the 500K threshold would never trigger

The benefit of a rolling window: **it automatically tracks the "current normal level,"** so it can catch genuine anomalies whether it's daytime or the middle of the night.

### What does receiving an alert mean?

```
You got an alert = a large amount of money suddenly flowed in (or out) in this single second — worth your attention.
```

The bot also tells you:
- **Buy/sell pressure**: is this big money "buying" or "selling"?
- **Price direction**: is the price rising or falling as the spike happens?
- **Multiple timeframes**: besides this second, are the 1-minute and 5-minute frames spiking too? (the more frames spike together, the more reliable the signal)

### Multi-timeframe: one loud bang vs. a sustained noise

Imagine you hear a loud bang on the street:

| Your reaction | Corresponding timeframe |
|---------------|-------------------------|
| "What was that just now?" | 1s frame: what happened in this instant |
| "Has there been a weird noise this whole last minute?" | 1m frame: short-term trend |
| "Has this area gotten louder and louder over the past five minutes?" | 5m frame: medium-term trend |

**Just one bang (1s spike only):**
> Someone set off a single firecracker on the street, then it went quiet. It might just be a random event.

**Sustained noise (1s + 1m spike):**
> The whole street has been noisy for the last minute. Something might really be happening.

**The whole neighborhood is roaring (all three frames spike):**
> It's gotten louder over the past five minutes and is now erupting. Something big is almost certainly going on.

From a trading perspective:

| Scenario | Meaning | Reliability |
|----------|---------|-------------|
| 1s spike only | Possibly a single large order; may not persist | ⭐ Low |
| 1s + 1m | Someone is trading heavily and continuously | ⭐⭐ Medium |
| All three frames spike | Large capital flowing in continuously; likely the start of a trend | ⭐⭐⭐ High |

**Simple rule: the more resonance stars, the more reliable the signal.**

---

## Configuration

All settings are managed via the `.env` file.

### Basic settings

| Variable | Default | Description |
|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | (required) | Telegram Bot Token |
| `SYMBOLS` | `BTCUSDT,ETHUSDT,SOLUSDT` | Pairs to monitor, comma-separated |
| `DEFAULT_N` | `8` | Default spike multiplier threshold (current-second volume >= average of the past N seconds × multiplier) |
| `WINDOW_SIZE` | `30` | Rolling window in seconds (used to compute the average volume) |
| `COOLDOWN_MINUTES` | `5` | Alert cooldown for the same pair (minutes) |
| `LATE_SIGNAL_PCT` | `0.5` | Anti-FOMO threshold: if, at alert time, the price has already surged/dropped more than this % within the rolling window (`WINDOW_SIZE` seconds), it is tagged "Beware Chasing (LATE_SIGNAL)" to warn against chasing |

### Multi-Timeframe Analysis (MTF)

| Variable | Default | Description |
|----------|---------|-------------|
| `ENABLE_MTF` | `true` | Whether to enable multi-timeframe analysis |
| `MTF_1M_THRESHOLD` | `2.4` | Spike multiplier threshold for the 1-minute frame |
| `MTF_5M_THRESHOLD` | `2.1` | Spike multiplier threshold for the 5-minute frame |
| `MTF_MIN_RESONANCE` | `1` | Minimum number of frames that must trigger together to send an alert (1–3) |

**Resonance levels:**

| Frames triggered | Level | Description |
|------------------|-------|-------------|
| 1 frame | Weak signal (green) | 1s spike only |
| 2 frames | Medium signal (yellow) | Dual-frame confirmation |
| 3 frames | Strong signal (red) | High-probability trend start |

### Absolute-value filtering

Prevents false signals during low-liquidity periods (e.g. late at night when volume is low and multipliers inflate easily).

| Variable | Default | Description |
|----------|---------|-------------|
| `ENABLE_ABSOLUTE_FILTER` | `true` | Whether to enable absolute-value filtering |
| `MIN_VOLUME_1S` | `3500000` | Default minimum 1-second traded value (USDT) |
| `MIN_VOLUME_1M` | `150000000` | Default minimum 1-minute traded value (USDT) |
| `MIN_VOLUME_5M` | `600000000` | Default minimum 5-minute traded value (USDT) |

Each pair can have dedicated thresholds, formatted as `MIN_VOLUME_{timeframe}_{pair}`:

```env
# BTC/USDT
MIN_VOLUME_1S_BTCUSDT=3500000
MIN_VOLUME_1M_BTCUSDT=150000000
MIN_VOLUME_5M_BTCUSDT=600000000

# ETH/USDT (about 40% of BTC)
MIN_VOLUME_1S_ETHUSDT=1400000
MIN_VOLUME_1M_ETHUSDT=60000000
MIN_VOLUME_5M_ETHUSDT=240000000

# SOL/USDT (about 15% of BTC)
MIN_VOLUME_1S_SOLUSDT=500000
MIN_VOLUME_1M_SOLUSDT=20000000
MIN_VOLUME_5M_SOLUSDT=80000000
```

### Proxy settings

If your network cannot reach the Telegram API directly (e.g. mainland China), you can configure a proxy:

```env
HTTPS_PROXY=http://127.0.0.1:7890
# or use SOCKS5
HTTPS_PROXY=socks5://127.0.0.1:1080
```

## Alert Example

```
🔥 BTC/USDT Volume Spike (High 12.5x)

📊 Multi-Timeframe Analysis:
┌─ 1s frame ─────────┐
│ Multiple: 12.50x 🔥
│ Current: 5.23M
│ Average: 418.40K
└────────────────┘
┌─ 1m frame ────────┐
│ Multiple: 3.12x 🔥
│ Current: 198.50M
│ Average: 63.62M
└────────────────┘
🎯 Resonance: ⭐⭐ (2/3)

💰 Price Info:
Current price: $97,432
30s change: +0.152% ↗️
Open: $97,420 | High: $97,445
Close: $97,432 | Low: $97,418
Candle: Big bullish 🟢

⏰ Time: 2026-05-05 03:15:42 UTC
💡 Suggestion: Dual-frame confirmation; a small position may be considered
```

### Alert grading

| Level | Condition | Icon |
|-------|-----------|------|
| Medium | Multiple >= N (threshold) | ⚠️ |
| High | Multiple >= N × 1.5 | 🔥 |
| Extreme | Multiple >= N × 3 | 🚨 |

> For example, with `DEFAULT_N=8`: 8–11x is Medium, 12–23x is High, and 24x or above is Extreme.

## Warm-up Phase

After startup, the bot needs to collect historical data before it can start monitoring:

| Stage | Wait time | Description |
|-------|-----------|-------------|
| 1s frame ready | ~30 sec | Collect 30 seconds of volume data |
| 1m frame ready | ~2 min | Accumulate at least 2 one-minute klines |
| 5m frame ready | ~10 min | Accumulate at least 2 five-minute klines |

During warm-up you can still receive 1s-frame alerts (after the 1s frame is ready).

## Advanced Usage

### Adding pairs to monitor

Add pairs to `SYMBOLS` in `.env`:

```env
SYMBOLS=BTCUSDT,ETHUSDT,SOLUSDT,XRPUSDT,DOGEUSDT
```

If absolute-value filtering is enabled, it's recommended to set dedicated thresholds for new pairs:

```env
MIN_VOLUME_1S_XRPUSDT=200000
MIN_VOLUME_1M_XRPUSDT=8000000
MIN_VOLUME_5M_XRPUSDT=32000000
```

> Threshold values can be estimated from the pair's 24-hour traded value on Binance.

### Tuning sensitivity

- **Too many alerts** — raise `DEFAULT_N` (e.g. 10–15) or raise the absolute-value thresholds
- **Too few alerts** — lower `DEFAULT_N` (e.g. 5) or lower the absolute-value thresholds
- **Only high-quality signals** — set `MTF_MIN_RESONANCE=2` (requires at least dual-frame confirmation)

### Running in the background (recommended)

Use `pm2` to manage the process and keep the program running continuously:

```bash
npm install -g pm2
pm2 start src/index.js --name volume-bot
pm2 save
pm2 startup   # auto-start on boot
```

View logs:

```bash
pm2 logs volume-bot
# or view the persistent log file
tail -f bot.log
```

## Logging

All logs are output both to the console and to the `bot.log` file. Main log tags:

| Tag | Description |
|-----|-------------|
| `[CONFIG]` | Configuration info at startup |
| `[WS]` | WebSocket connection status (connect, disconnect, reconnect) |
| `[WARMUP]` | Warm-up progress |
| `[MTF]` | Multi-timeframe ready notifications |
| `[ALERT]` | Triggered alert (includes multiple, price, resonance level) |
| `[SENT]` | Message sent successfully |
| `[SEND_ERR]` | Message failed to send |
| `[BOT]` | Telegram bot events |

## FAQ

**Q: No alerts after starting?**
- Check that you've sent `/start` to the bot
- Use `/status` to confirm the alert status is "enabled"
- Warm-up takes ~30 sec; please be patient
- The threshold may be too high; try lowering `DEFAULT_N`

**Q: Too many alerts?**
- Raise `DEFAULT_N` (8–15 recommended)
- Enable absolute-value filtering `ENABLE_ABSOLUTE_FILTER=true`
- Increase the cooldown time `COOLDOWN_MINUTES`

**Q: Can't connect to Telegram?**
- Confirm `TELEGRAM_BOT_TOKEN` is correct
- If you're in mainland China, configure `HTTPS_PROXY`
- Check whether the firewall allows outbound connections

**Q: WebSocket disconnects frequently?**
- Check network stability
- The bot has built-in auto-reconnect and heartbeat detection; brief disconnects recover automatically

## Architecture

```
Binance WebSocket API
  │
  ├── BTCUSDT@kline_1s ──┐
  ├── ETHUSDT@kline_1s ──┼── 1s data → rolling window (30s) → multiplier calc
  └── SOLUSDT@kline_1s ──┘         │
                                   ├── 1m accumulation → MTF 1m analysis
                                   ├── 5m accumulation → MTF 5m analysis
                                   │
                                   ▼
                          resonance detection + filtering
                                   │
                                   ▼
                        Telegram bot pushes alert
```

## License

MIT
