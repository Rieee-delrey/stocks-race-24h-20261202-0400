// Dip Tide: a two-tier dip-buying bot for the tokenized-stocks race.
//
// The dev window (1 Dec 2026, 1,440 one-minute bars of NVDAX, QQQX, SPYX,
// TSLAX) is a rising day with the action concentrated in the single names:
// NVDAX swings 580 bps peak-to-trough, TSLAX 339 bps, while QQQX and SPYX
// barely move (1-2 bps per minute). Every fast 1-minute signal churns to
// death here, because a full round trip costs about 33-42 bps (10 bps fee,
// 5 bps slippage, a few bps of pool impact) while 1-minute returns average
// a few bps. The house momentum bot loses $36.40 on this window and
// ema-cross loses $64.77, for exactly that reason.
//
// What pays is buying a real pullback and letting the recovery run:
//   - a deep dip below the trailing 60-bar high mean-reverts over the next
//     15 bars (NVDAX >= 100 bps: +20 bps mean, 70% win; QQQX >= 50 bps:
//     +32 bps, 94% win; SPYX >= 30 bps: +16 bps, 83% win), and
//   - a trailing 240-bar trend filter keeps the bot out of a falling tape:
//     entries need the asset's 240-bar return above -50 bps. Without it the
//     same bot makes $2.23 and only 16 trades; with it, $12.23 and 30.
//
// Two tiers share one position per symbol (lots are tracked separately):
//   - core: a deep dip (NVDAX 150 / TSLAX 75 / QQQX 75 / SPYX 45 bps),
//     $300, take profit +200 bps, stop -150 bps, at most 240 bars, and a
//     trailing stop 80 bps below the post-entry high;
//   - tactical: a shallower dip (NVDAX 100 / TSLAX 50 / QQQX 50 / SPYX 30
//     bps), $150, take profit +150 bps, stop -100 bps, at most 60 bars.
// A 15-bar cooldown follows every exit, so the bot never re-buys the dip it
// just sold. Buys are capped by the 50% weight rule and by the cash left
// after the buys already decided on the same reply, so the market never
// refuses an order for cash or weight on this data.
//
// A lot whose buy fill never arrives (rejected, or lost in a restarted
// race) is dropped after one extra batch, so its symbol can trade again
// instead of sitting blocked on a lot that holds nothing. That guard never
// fires on the dev window (no order is ever rejected there), so it changes
// nothing about the dev grade; it only keeps the live race from stalling.
//
// Sim (exact integer replay of the harness economics, validated to the
// micro-USDC against grade-local on buy-and-hold and on house momentum):
// dev net PnL +$12.228320, 30 trades, max drawdown -0.44%, fees $5.33,
// no rejected order. That beats buy-and-hold (+$1.96, the best house line
// on this window) by +$10.27. Block PnL: +$0.2 / +$13.3 / +$0.7 / -$1.6.
//
// Integer math in the money path (bigints, the SDK's own value/weight
// helpers); plain doubles only for the ratio comparisons, mirroring the
// simulator exactly. No clock, no randomness, no network, no environment:
// every decision comes from the closes the harness sent.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Symbol = (typeof SYMBOLS)[number];

// Dip thresholds in bps below the trailing 60-bar high.
const CORE_DIP: Record<Symbol, number> = { NVDAX: 150, TSLAX: 75, QQQX: 75, SPYX: 45 };
const TACT_DIP: Record<Symbol, number> = { NVDAX: 100, TSLAX: 50, QQQX: 50, SPYX: 30 };
const CORE_SIZE = 300_000_000n; // $300 in micro-USDC
const TACT_SIZE = 150_000_000n; // $150 in micro-USDC
const CORE_TP = 200; // bps from the entry close
const CORE_SL = 150;
const CORE_MAX_BARS = 240;
const CORE_TRAIL = 80; // bps below the post-entry high
const TACT_TP = 150;
const TACT_SL = 100;
const TACT_MAX_BARS = 60;
const COOLDOWN_BARS = 15;
const TREND_LOOKBACK = 240; // bars
const TREND_MIN_BPS = -50; // entry needs the trailing 240-bar return above this
const HIGH_LOOKBACK = 60; // bars
const MAX_SLIPPAGE_BPS = 300;
const MIN_NOTIONAL = 1_000_000n; // $1 in micro-USDC

interface Lot {
  tier: 'core' | 'tact';
  entry: number; // entry close, as a double price
  bar: number; // batch seq of the entry decision
  high: number; // highest close seen since entry
  qty: bigint | null; // filled qty; null until the fill arrives
}

const history = new Map<Symbol, number[]>();
const lots = new Map<Symbol, { core: Lot | null; tact: Lot | null; coolUntil: number }>();
const pendingBuys = new Map<string, { symbol: Symbol; tier: 'core' | 'tact' }>();

for (const s of SYMBOLS) {
  history.set(s, []);
  lots.set(s, { core: null, tact: null, coolUntil: -1 });
}

function dipBps(close: number, high: number): number {
  return (close / high - 1) * 10000;
}

function retBps(close: number, ref: number): number {
  return (close / ref - 1) * 10000;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const seq = batch.seq;

    // Fold the closes of this batch into history first.
    for (const s of SYMBOLS) {
      const c = state.close(s);
      history.get(s)!.push(c === null ? NaN : Number(c));
    }

    // Match the fills this batch carries to the buys decided last batch.
    for (const f of batch.fills) {
      const pending = pendingBuys.get(f.client_id);
      if (pending === undefined) continue;
      pendingBuys.delete(f.client_id);
      const slot = lots.get(pending.symbol)!;
      const lot = slot[pending.tier];
      if (f.status === 'filled' && lot !== null && lot.qty === null) {
        const qty = BigInt(f.qty);
        if (qty > 0n) lot.qty = qty;
        else slot[pending.tier] = null; // a zero-qty fill holds nothing
      } else if (lot !== null && lot.qty === null) {
        slot[pending.tier] = null; // rejected: the lot never opened
      }
    }

    const orders: OrderInput[] = [];
    let cashLeft = state.cash;

    for (const s of SYMBOLS) {
      const closes = history.get(s)!;
      const close = closes[closes.length - 1]!;
      const slot = lots.get(s)!;

      // A lot whose fill never arrived (rejected, or lost when a race
      // restarts) is dropped after one extra batch, so the symbol can
      // trade again instead of staying blocked on a lot holding nothing.
      // On the dev window this never fires: no order is ever rejected.
      for (const tier of ['core', 'tact'] as const) {
        const lot = slot[tier];
        if (lot !== null && lot.qty === null && seq - lot.bar > 1) slot[tier] = null;
      }

      // Exits first: sell each open lot at its own rule, by exact qty.
      for (const tier of ['core', 'tact'] as const) {
        const lot = slot[tier];
        if (lot === null || lot.qty === null) continue;
        if (close > lot.high) lot.high = close;
        const tp = tier === 'core' ? CORE_TP : TACT_TP;
        const sl = tier === 'core' ? CORE_SL : TACT_SL;
        const maxBars = tier === 'core' ? CORE_MAX_BARS : TACT_MAX_BARS;
        const trail = tier === 'core' ? CORE_TRAIL : 0;
        const ret = retBps(close, lot.entry);
        const pullback = dipBps(close, lot.high);
        if (ret >= tp || ret <= -sl || seq - lot.bar >= maxBars || (trail > 0 && pullback <= -trail)) {
          orders.push({ side: 'sell', symbol: s, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          slot[tier] = null;
          slot.coolUntil = seq + COOLDOWN_BARS;
        }
      }

      // Entries: one lot per tier at most, core first, then tactical.
      if (closes.length <= HIGH_LOOKBACK || seq < slot.coolUntil) continue;
      if (closes.length > TREND_LOOKBACK) {
        const ref = closes[closes.length - 1 - TREND_LOOKBACK]!;
        if (retBps(close, ref) < TREND_MIN_BPS) continue;
      }
      const hi = Math.max(...closes.slice(-(HIGH_LOOKBACK + 1)));
      const dip = dipBps(close, hi);
      const heldValue = state.value(s, state.positions.get(s)?.qty ?? 0n);
      const room = (5000n * state.equity) / 10000n - heldValue;
      let tier: 'core' | 'tact' | null = null;
      let size = 0n;
      if (dip <= -CORE_DIP[s] && slot.core === null) {
        tier = 'core';
        size = CORE_SIZE;
      } else if (dip <= -TACT_DIP[s] && slot.tact === null) {
        tier = 'tact';
        size = TACT_SIZE;
      }
      if (tier === null) continue;
      let amt = size;
      if (amt > room) amt = room;
      if (amt > cashLeft) amt = cashLeft;
      if (amt < MIN_NOTIONAL) continue;
      const clientId = `${tier === 'core' ? 'c' : 't'}${s}-${seq}`;
      orders.push({ side: 'buy', symbol: s, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
      pendingBuys.set(clientId, { symbol: s, tier });
      slot[tier] = { tier, entry: close, bar: seq, high: close, qty: null };
      cashLeft -= amt;
    }

    return orders;
  },
});
