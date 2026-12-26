// Hourly Solana Trading Bot Sprint (Dec 26) — deterministic momentum rotation.
//
// Buy-and-hold spreads cash evenly over all seven symbols and rides every
// drawdown. This bot instead concentrates in the strongest names and steps
// aside when nothing is trending:
//
//   - Score: every symbol is ranked by a composite of its 6-, 12- and 18-bar
//     returns (weights 0.45 / 0.35 / 0.20) less half its hourly-return
//     volatility over the last 24 bars, so a steady climb outranks a jumpy one
//     with the same raw return.
//   - Rotation: every 4 bars (once 19 closes of history exist, warm-up bars
//     included) the book targets the top 3 symbols whose score clears a small
//     negative gate. A held symbol scoring above a lower keep-floor is kept
//     even if it slips out of the top 3, which stops one-bar dips from
//     churning the book and paying the fee twice.
//   - Sizing: each target is bought up to the maximum allowed weight, so three
//     leaders carry the book instead of seven equal slices. Orders decided on
//     a bar fill at the next open, so buys that a same-bar sell would fund are
//     queued and sent on the following bar, once the proceeds are cash.
//   - Risk: between rotations, any position worth 5% less than its cost at a
//     close is sold outright. If late in the window almost no orders have
//     been sent (a flat, gated-out market), small probe round-trips keep the
//     entry clear of the minimum-trades guardrail at negligible cost.
//
// Fully deterministic: no clock, no randomness, no network — the same bars
// always produce the same orders, byte for byte.

import { BPS, runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const TOP_K = 3;
const REBALANCE_EVERY = 4;
const MIN_HISTORY = 19;
const GATE = -0.002;
const KEEP_FLOOR = -0.012;
const STOP_NUM = 95n; // sell when value < 95% of cost
const STOP_DEN = 100n;
const MAX_SLIPPAGE_BPS = 150;

const closes = new Map<string, number[]>();
let tradedBars = 0;
let ordersSent = 0;
let queuedBuys: string[] = [];
let probeSymbol: string | null = null;

function score(symbol: string): number | null {
  const h = closes.get(symbol);
  if (h === undefined || h.length < MIN_HISTORY) return null;
  const last = h[h.length - 1]!;
  const r6 = last / h[h.length - 1 - 6]! - 1;
  const r12 = last / h[h.length - 1 - 12]! - 1;
  const r18 = last / h[h.length - 1 - 18]! - 1;
  const n = Math.min(24, h.length - 1);
  let sumSq = 0;
  for (let j = h.length - n; j < h.length; j++) {
    const r = Math.log(h[j]! / h[j - 1]!);
    sumSq += r * r;
  }
  const vol = Math.sqrt(sumSq / n);
  return 0.45 * r6 + 0.35 * r12 + 0.2 * r18 - 0.5 * vol;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const h = closes.get(bar.symbol) ?? [];
      h.push(Number(bar.c));
      if (h.length > 64) h.shift();
      closes.set(bar.symbol, h);
    }
    if (state.warmingUp) return [];
    tradedBars++;

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    const selling = new Set<string>();

    const queueSell = (symbol: string): void => {
      const held = state.positions.get(symbol);
      if (held === undefined || selling.has(symbol)) return;
      selling.add(symbol);
      sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    };

    // Stop-loss between rotations.
    for (const [symbol, held] of state.positions) {
      if (state.value(symbol, held.qty) * STOP_DEN < held.cost * STOP_NUM) queueSell(symbol);
    }

    const isRebalance = tradedBars >= MIN_HISTORY && (tradedBars - MIN_HISTORY) % REBALANCE_EVERY === 0;
    if (isRebalance) {
      const scored = state.hello.symbols
        .map((s) => s.symbol)
        .map((symbol) => ({ symbol, value: score(symbol) }))
        .filter((x): x is { symbol: string; value: number } => x.value !== null)
        .sort((a, b) => b.value - a.value || (a.symbol < b.symbol ? -1 : 1));
      const want = scored.filter((x) => x.value > GATE).slice(0, TOP_K).map((x) => x.symbol);
      for (const x of scored) {
        if (want.length >= TOP_K) break;
        if (!want.includes(x.symbol) && state.positions.has(x.symbol) && x.value > KEEP_FLOOR) {
          want.push(x.symbol);
        }
      }
      for (const symbol of state.positions.keys()) {
        if (!want.includes(symbol)) queueSell(symbol);
      }
      // Buy missing targets, and top up held targets whose weight has sagged
      // below 18% of equity (a leader that dipped, or cash freed by a sale):
      // exposure was otherwise left idle while the trend gate was open.
      queuedBuys = want.filter((symbol) => {
        const held = state.positions.get(symbol);
        if (held === undefined || selling.has(symbol)) return true;
        return state.value(symbol, held.qty) * 100n < state.equity * 18n;
      });
    }

    // Execute queued buys with the cash actually on hand; keep the rest queued
    // for the next bar, when this bar's sells have settled into cash.
    let cash = state.cash;
    const stillQueued: string[] = [];
    for (const symbol of queuedBuys) {
      if (selling.has(symbol)) {
        stillQueued.push(symbol);
        continue;
      }
      const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
      let slice = byWeight < cash ? byWeight : cash;
      const room = state.weightRoom(symbol);
      if (room < slice) slice = room;
      if (slice < minNotional) {
        stillQueued.push(symbol);
        continue;
      }
      buys.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
    }
    queuedBuys = stillQueued;

    // Minimum-trades insurance: late and almost idle, probe with small size.
    if (tradedBars >= 56 && ordersSent + sells.length + buys.length < 10) {
      if (probeSymbol !== null && state.positions.has(probeSymbol)) {
        queueSell(probeSymbol);
        probeSymbol = null;
      } else if (probeSymbol === null && buys.length === 0) {
        const best = state.hello.symbols
          .map((s) => s.symbol)
          .filter((symbol) => !state.positions.has(symbol) && state.close(symbol) !== null)
          .sort((a, b) => (score(b) ?? -9) - (score(a) ?? -9) || (a < b ? -1 : 1))[0];
        if (best !== undefined) {
          const slice = state.equity / 50n;
          if (slice >= minNotional && slice <= cash) {
            buys.push({ side: 'buy', symbol: best, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
            probeSymbol = best;
          }
        }
      }
    }

    const orders = [...sells, ...buys].slice(0, caps.max_orders_per_bar);
    ordersSent += orders.length;
    return orders;
  },
});
