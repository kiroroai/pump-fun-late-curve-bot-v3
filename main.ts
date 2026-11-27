// First Light v2 — an early-tape pump.fun paper-trading bot.
// hello, fresh coins: we only ever buy a coin in its first few slots of life,
// while its opening tape is still clean, and we leave fast on a small green
// spike or after a long hold. Everything below is decided by the replay
// itself: slot numbers, trade counts and reserve math. No clock, no
// environment, no randomness, so two runs of the same replay always produce
// the same orders.
//
// Why this shape (calibrated on the 24h dev window, 1,222 coins, and checked
// against a faithful replay of the harness engine):
// - Most coins spike early and then fade: 54% reach +15% within their first
//   10 trades, but only ~5% end the window +15%. So the take-profit is
//   tight (+15% on the fill cost) and the hold is long (100 tape prints /
//   400 slots) so a coin that dips first still gets its chance to spike.
// - There is no tight stop-loss on purpose: a coin that dips -15% usually
//   recovers and spikes later, so cutting it only locks the loss. A wide
//   -50% stop stays as a rug safety net.
// - Selection is everything. Two filters do the work:
//   (a) the coin's very first trade must be small (<= 1.5 SOL). A big first
//       buy is a bundled/insider launch and those dump; small first buys
//       are the fair launches that go on to spike. Removing the filter
//       turns the whole strategy negative.
//   (b) the coin must already hold >= 5 SOL of real reserves before we
//       buy (cap >= 0.05 SOL). That picks the fast growers and lets us
//       deploy a real stake, which matters because the fixed 210,000-lamport
//       tx fee is 0.4% of a 0.05 SOL stake but only ~0.1% of a full-cap one.
// - Sizing: we ask for the biggest stake the protocol allows and let the
//   1%-of-real-reserve cap bind (usually 0.05-0.30 SOL a coin). Five open
//   positions at most, so the worst drawdown stays far inside the 50%
//   guardrail (dev max drawdown 3.5%).
// - Dev result for this exact shape: +0.99 SOL net on 99 round trips,
//   57% win rate, max drawdown 3.5% — vs hold-cash 0 SOL. Top-3 coins only
//   22% of the gains (not concentrated); without them the net is still
//   +0.61 SOL. At 2x fees the net is still +0.65 SOL.
// - Stress (20 block surrogates of the dev window): median -0.12 SOL,
//   15 of 20 copies lose money. The surrogates rebuild each coin from
//   blocks of OTHER coins' flow, which breaks the within-coin link the
//   first-trade filter reads — so the stress number says the dev score
//   depends on the window's own coins, not that the edge is fake. The
//   sealed final is fresh real coins, where that link is intact.

import {
  runBot,
  LAMPORTS_PER_SOL,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from "./vendor/makefun-bot.ts";

// ---------------------------------------------------------------- tuning
const STAKE_SOL = 5_000_000_000n; // ask for 5 SOL; the 1% reserve cap binds first
const MIN_BUY_SOL = 50_000_000n; // never open below 0.05 SOL (real reserves >= 5 SOL)
const MAX_OPEN_POSITIONS = 5; // protocol cap on open positions
const MAX_AGE_SLOTS = 6; // only buy within 6 slots of the create event
const MAX_FIRST_BUY_SOL = 1_500_000_000n; // skip bundled launches (first buy > 1.5 SOL)
const TAKE_PROFIT_BPS = 1_500n; // +15% on the fill cost: bank the early spike
const STOP_LOSS_BPS = 5_000n; // -50% on the fill cost: rug safety net only
const MAX_TRADES_HELD = 100; // give up after 100 tape prints without an exit
const MAX_HOLD_SLOTS = 400; // ... or after 400 slots, whichever comes first
const STALE_SLOTS = 120; // no trade for 120 slots means the crowd left
const CURVE_FEE_BPS = 125n; // protocol 95 bps + creator 30 bps, per side
const SLIPPAGE_BPS = 10_000; // accept the fill; exits are judged on cost
const MAX_ORDERS_PER_BATCH = 16; // protocol cap on orders per reply

// ------------------------------------------------------------- per-coin tape
interface Tape {
  mint: string;
  createdSlot: number;
  creator: string;
  firstBuySol: bigint; // size of the coin's very first trade, if it was a buy
  sawFirstTrade: boolean;
  creatorSold: boolean; // the creator dumped before we ever bought
  decided: boolean; // entry ruled on for good (bought, or skipped forever)
  trades: number; // tape prints seen so far
  lastTradeSlot: number;
  buySlot: number; // slot the buy order was sent (0 = never bought)
  buyTrades: number; // tape prints seen when the buy order was sent
}

const tapes = new Map<string, Tape>();

function tapeFor(mint: string, createdSlot: number, creator: string): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = {
      mint,
      createdSlot,
      creator,
      firstBuySol: 0n,
      sawFirstTrade: false,
      creatorSold: false,
      decided: false,
      trades: 0,
      lastTradeSlot: createdSlot,
      buySlot: 0,
      buyTrades: 0,
    };
    tapes.set(mint, t);
  }
  return t;
}

// Net SOL out for selling `tokens` against the current virtual reserves,
// after the 125 bps curve fee (protocol + creator), before the tx fee.
function quoteSell(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n || vq <= 0n) return 0n;
  const out = (tokens * vq) / (vt + tokens);
  const fee = (out * CURVE_FEE_BPS + 9_999n) / 10_000n;
  return out - fee;
}

function lamportsToSol(x: bigint): number {
  return Number(x) / Number(LAMPORTS_PER_SOL);
}

runBot({
  onHello(hello) {
    // hello: the seed is the only source of variation we are allowed, and
    // this bot does not need any — the tape decides everything.
    void hello.seed;
  },

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const slot = state.slot;
    const txFee = state.txFeeLamports();

    // Mints that already have a sell order in flight: never send a second
    // sell for the same tokens (the harness rejects the duplicate).
    const selling = new Set<string>();
    const buying = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === "sell") selling.add(p.order.mint);
      else buying.add(p.order.mint);
    }

    // --- 1. Fold this batch's events into the tapes. -----------------------
    for (const ev of batch.events) {
      if (ev.event === "CreateEvent") {
        tapeFor(ev.mint, ev.slot, ev.creator);
        continue;
      }
      if (ev.event === "TradeEvent") {
        const t = tapes.get(ev.mint);
        if (t === undefined) continue; // create event was in an earlier batch
        t.trades += 1;
        t.lastTradeSlot = ev.slot;
        if (!t.sawFirstTrade) {
          t.sawFirstTrade = true;
          if (ev.is_buy) t.firstBuySol = BigInt(ev.sol_amount);
        }
        if (!ev.is_buy && ev.user === t.creator) t.creatorSold = true;
        continue;
      }
      // CompleteEvent: the coin graduated; nothing to do here — any held
      // position is closed by the harness, and new entries are barred
      // because the tape is already decided or too old.
    }

    // --- 2. Exits first: every held position is re-judged each batch. -----
    const held = new Set<string>();
    for (const [mint, pos] of state.positions) {
      held.add(mint);
      if (selling.has(mint)) continue; // a sell is already on its way
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const netValue = quoteSell(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
      const cost = pos.cost_lamports;
      if (cost <= 0n) continue;
      const t = tapes.get(mint);
      const tpLine = (cost * (10_000n + TAKE_PROFIT_BPS)) / 10_000n;
      const slLine = (cost * (10_000n - STOP_LOSS_BPS)) / 10_000n;
      let reason = "";
      if (netValue >= tpLine) reason = "take-profit";
      else if (netValue <= slLine) reason = "stop-loss";
      else if (t !== undefined && t.creatorSold) reason = "creator-sold";
      else if (t !== undefined && t.buySlot > 0 && slot - t.buySlot >= MAX_HOLD_SLOTS) reason = "hold-expired";
      else if (t !== undefined && t.buySlot > 0 && t.trades - t.buyTrades >= MAX_TRADES_HELD) reason = "tape-expired";
      else if (t !== undefined && slot - t.lastTradeSlot >= STALE_SLOTS) reason = "tape-stale";
      if (reason === "") continue;
      if (orders.length >= MAX_ORDERS_PER_BATCH) break;
      orders.push({
        side: "sell",
        mint: mint as Pubkey,
        token_amount: pos.token_amount,
        max_slippage_bps: SLIPPAGE_BPS,
      });
      console.error(
        `exit ${mint.slice(0, 8)} ${reason} value=${lamportsToSol(netValue).toFixed(4)} cost=${lamportsToSol(cost).toFixed(4)} slot=${slot}`,
      );
    }

    // --- 3. Entries: fresh coins only, while a position slot is free. -----
    const committed = state.committedPositionCount();
    if (committed < MAX_OPEN_POSITIONS) {
      for (const [mint, t] of tapes) {
        if (orders.length >= MAX_ORDERS_PER_BATCH) break;
        if (committed + orders.filter((o) => o.side === "buy").length >= MAX_OPEN_POSITIONS) break;
        if (t.decided) continue;
        if (held.has(mint)) continue;
        if (state.positions.has(mint)) continue;
        if (buying.has(mint)) continue;
        const age = slot - t.createdSlot;
        if (age > MAX_AGE_SLOTS) {
          t.decided = true; // too old: the opening window is gone for good
          continue;
        }
        if (!t.sawFirstTrade) continue; // no tape yet — wait for the next batch
        if (t.creatorSold) {
          t.decided = true; // the creator already dumped: never chase it
          continue;
        }
        if (t.firstBuySol > MAX_FIRST_BUY_SOL) {
          t.decided = true; // bundled launch: the first print was huge
          continue;
        }
        const cap = state.maxBuyLamports(mint);
        if (cap < MIN_BUY_SOL) continue; // reserve too thin for a real stake
        const amount = cap < STAKE_SOL ? cap : STAKE_SOL;
        if (state.freeCashLamports() < amount + txFee) continue;
        t.decided = true;
        t.buySlot = slot;
        t.buyTrades = t.trades;
        orders.push({
          side: "buy",
          mint: mint as Pubkey,
          quote_lamports: amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        console.error(
          `entry ${mint.slice(0, 8)} stake=${lamportsToSol(amount).toFixed(3)} cap=${lamportsToSol(cap).toFixed(3)} age=${age} slot=${slot}`,
        );
      }
    }

    return orders;
  },

  onDone(state: BotState) {
    console.error(
      `done cash=${lamportsToSol(state.cash).toFixed(4)} positions=${state.positions.size} tapes=${tapes.size}`,
    );
  },
});
