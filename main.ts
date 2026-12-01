// Breakout Rider — cbBTC 1-minute scalp bot for make.fun btc-race-4h-20261201-1000.
//
// Design: a core-satellite drift scalper, written from scratch for this race.
//
//   * CORE (85% of equity): rides the slow drift. It buys when the close is above
//     its 30-bar average (the trend is up) and exits only on a real trend break —
//     the close under its 60-bar average by 4%, or a 5% pullback from the core's
//     peak. Wide exits matter: narrow ones sell the dip and rebuy the recovery —
//     on the dev window a 3% trailing stop sold the bottom and cost $21.
//     The core is what makes money: on 1-minute bars the predictable edge is
//     the slow drift, not the next bar, so the core holds through the noise.
//   * SATELLITE ($120 slices, the $100 minimum notional plus a safety margin):
//     buys dips — a close a full sigma under its 20-bar mean, ticking back up —
//     and sells rips, with a +50 / -50 bps take-profit and stop. Buying after a
//     down move, not after an up move, is what keeps the 1-bar fill lag from
//     eating the trade. Small size keeps the round-trip cost near 15 bps instead
//     of the ~40 bps a full-size round trip pays in price impact on this pool.
//   * ACTIVITY FLOOR: the race needs 20+ filled orders per 240 bars, so if 10
//     bars pass with no fill the bot flips its satellite anyway (buy when flat,
//     sell when held). A forced $120 round trip costs about $0.18 and, held ~10
//     bars, earns the drift back on average — cheap insurance for the guardrail.
//
// Everything is deterministic: no randomness, no clock, no network, no files.
// Indicators are plain EMAs / simple averages over the closes the harness sent.
// Position state is driven only by the fills the harness reports, never assumed
// from orders sent: an order fills at the next bar's open, and a rejected order
// must not move the bot's books.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const CORE_FRAC_NUM = 85n; // core target: 85% of equity
const CORE_FRAC_DEN = 100n;
const SAT_USD = 120_000_000n; // satellite slice, quote units ($120: stays above the
// $100 minimum sell notional even after a -50 bps stop)
const MIN_NOTIONAL = 100_000_000n; // $100, the competition minimum
const MAX_SLIP_BPS = 100; // 1%: wide enough that gap opens never reject a fill
const HISTORY = 61; // closes kept (SMA60 + 1)
const FLOOR_BARS = 10; // activity floor: a fill at least this often
const SAT_TP_BPS = 50; // satellite take-profit, bps vs its fill price
const SAT_SL_BPS = 50; // satellite stop-loss, bps vs its fill price
const SAT_BUY_Z = -1.0; // satellite buys only a real dip: 1 sigma under SMA20
const SAT_SELL_Z = 0.5; // satellite sells once back above the mean
const CORE_EXIT_BPS = 400; // core exit: close 4% under its 60-bar average
const CORE_TRAIL_BPS = 500; // core exit: 5% pullback from the core peak
const BAR_STD_BPS = 75; // typical 1-bar move, 7.5 bps, for the z-score scale

const closes: number[] = []; // closes in USDC, oldest first
// Core lifecycle: flat -> buying -> held -> selling -> flat. Only fills move it.
let coreState: 'flat' | 'buying' | 'held' | 'selling' = 'flat';
let coreOrderSeq = -1; // seq the pending core order was decided on
let corePeak = 0; // highest close seen while the core is held, USDC
let satQty = 0n; // satellite quantity held (qty units, 1e8 per cbBTC)
let satEntry = 0; // satellite fill price, USDC
let satOrderSeq = -1; // seq the pending satellite order was decided on
let lastFillSeq = -1000; // seq of the last batch that reported a fill

function sma(n: number): number | null {
  if (closes.length < n) return null;
  let s = 0;
  for (let i = closes.length - n; i < closes.length; i++) s += closes[i];
  return s / n;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  if (state.warmingUp) return [];
  const closeRaw = state.close(SYMBOL);
  if (closeRaw === null) return [];
  const close = Number(closeRaw) / 100000; // price_scale 5 -> USDC

  // Fold in this batch's fills first: they are the only truth about positions.
  // A fill for an order decided on batch k is reported in batch k + 1, so a
  // pending order with no fill by then was rejected.
  for (const f of batch.fills) {
    if (f.symbol !== SYMBOL) continue;
    if (f.status === 'filled') {
      lastFillSeq = state.seq;
      const qty = BigInt(f.qty);
      if (f.side === 'buy' && f.client_id.startsWith('core-')) {
        coreState = 'held';
        corePeak = Number(f.price) / 100000;
      } else if (f.side === 'sell' && f.client_id.startsWith('core-')) {
        coreState = 'flat';
        corePeak = 0;
      } else if (f.side === 'buy' && f.client_id.startsWith('sat-')) {
        satQty = qty;
        satEntry = Number(f.price) / 100000;
      } else if (f.side === 'sell' && f.client_id.startsWith('sat-')) {
        satQty = 0n;
        satEntry = 0;
      }
    }
  }
  if (coreState === 'buying' && state.seq > coreOrderSeq + 1) coreState = 'flat';
  if (coreState === 'selling' && state.seq > coreOrderSeq + 1) coreState = 'held';
  if (satOrderSeq >= 0 && state.seq > satOrderSeq + 1) satOrderSeq = -1;

  // Reconcile: the satellite cannot exceed the whole position.
  const held = state.positions.get(SYMBOL);
  const totalQty = held ? held.qty : 0n;
  if (satQty > totalQty) satQty = totalQty;
  const coreQty = totalQty - satQty;
  if (coreState === 'held' && coreQty === 0n) coreState = 'flat';

  // Update history with this close.
  closes.push(close);
  if (closes.length > HISTORY) closes.shift();
  if (coreState === 'held') corePeak = Math.max(corePeak, close);

  const orders: OrderInput[] = [];
  const sma20 = sma(20);
  const sma30 = sma(30);
  const sma60 = sma(60);
  const z20 = sma20 === null ? null : ((close - sma20) / sma20) * 10000 / BAR_STD_BPS;
  const prevClose = closes.length >= 2 ? closes[closes.length - 2] : close;
  const barsSinceFill = state.seq - lastFillSeq;
  const equity = state.equity;

  // --- CORE: buy on an uptrend, exit only on a trend break. ---
  if (coreState === 'flat') {
    if (sma30 !== null && close > sma30) {
      const notional = (equity * CORE_FRAC_NUM) / CORE_FRAC_DEN;
      const spend = notional < state.cash ? notional : state.cash;
      if (spend >= MIN_NOTIONAL) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIP_BPS, client_id: `core-${state.seq}` });
        coreState = 'buying';
        coreOrderSeq = state.seq;
      }
    }
  } else if (coreState === 'held' && coreQty > 0n) {
    const trendBroken = sma60 !== null && close < (sma60 * (10000 - CORE_EXIT_BPS)) / 10000;
    const pulledBack = corePeak > 0 && close < (corePeak * (10000 - CORE_TRAIL_BPS)) / 10000;
    if (trendBroken || pulledBack) {
      orders.push({ side: 'sell', symbol: SYMBOL, qty: coreQty, max_slippage_bps: MAX_SLIP_BPS, client_id: `core-x-${state.seq}` });
      coreState = 'selling';
      coreOrderSeq = state.seq;
    }
  }

  // --- SATELLITE: buy dips (a close a full sigma under its 20-bar mean, ticking
  // back up), sell rips, plus the activity floor. Buying after a down move, not
  // after an up move, is what keeps the 1-bar fill lag from eating the trade:
  // the move that triggered the buy is already over, so the fill does not chase
  // it, and the hold then collects the drift instead of giving it back. ---
  const satValue = satQty > 0n ? state.value(SYMBOL, satQty) : 0n;
  if (satQty === 0n && satOrderSeq < 0) {
    const signalBuy = z20 !== null && z20 < SAT_BUY_Z && close > prevClose;
    const floorBuy = barsSinceFill >= FLOOR_BARS && closes.length >= 30;
    if ((signalBuy || floorBuy) && state.cash >= SAT_USD) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SAT_USD, max_slippage_bps: MAX_SLIP_BPS, client_id: `sat-${state.seq}` });
      satOrderSeq = state.seq;
    }
  } else if (satQty > 0n && satValue >= MIN_NOTIONAL) {
    const signalSell = z20 !== null && z20 > SAT_SELL_Z;
    const takeProfit = satEntry > 0 && close >= (satEntry * (10000 + SAT_TP_BPS)) / 10000;
    const stopLoss = satEntry > 0 && close <= (satEntry * (10000 - SAT_SL_BPS)) / 10000;
    const floorSell = barsSinceFill >= FLOOR_BARS;
    if (signalSell || takeProfit || stopLoss || floorSell) {
      orders.push({ side: 'sell', symbol: SYMBOL, qty: satQty, max_slippage_bps: MAX_SLIP_BPS, client_id: `sat-x-${state.seq}` });
      satOrderSeq = state.seq;
    }
  }

  return orders;
}

await runBars({ onBatch });
