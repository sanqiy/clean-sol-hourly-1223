// SOL/USDC hourly trend timer: hold SOL only while the 10h EMA sits
// above the 40h EMA and 24h momentum is positive; otherwise sit in
// USDC. Position size scales down as 24-bar volatility rises, so a
// falling, turbulent tape is mostly avoided rather than ridden.
import { runBars } from "./vendor/makefun-bars.ts";
import type { OrderInput } from "./vendor/makefun-bars.ts";

const solCloses: number[] = [];
let symbol = "SOL";

function ema(xs: number[], span: number): number {
  const k = 2 / (span + 1);
  let v = xs[0];
  for (let i = 1; i < xs.length; i++) v = xs[i] * k + v * (1 - k);
  return v;
}

await runBars({
  onHello(state) {
    // Trade SOL when present; otherwise the first listed symbol.
    if (!state.symbols.has("SOL") && state.hello.symbols.length > 0)
      symbol = state.hello.symbols[0].symbol;
  },
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      if (bar.symbol !== symbol) continue;
      solCloses.push(Number(BigInt(bar.c)));
      if (solCloses.length > 72) solCloses.shift();
    }
    if (state.warmingUp || solCloses.length < 42) return [];
    const xs = solCloses;
    const fast = ema(xs, 10), slow = ema(xs, 40);
    const mom24 = xs[xs.length - 1] / xs[xs.length - 25] - 1;
    const rets: number[] = [];
    for (let i = xs.length - 24; i < xs.length; i++) rets.push(Math.log(xs[i] / xs[i - 1]));
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
    const pos = state.positions.get(symbol);
    const heldQty = pos?.qty ?? 0n;
    const trendOn = fast > slow && mom24 > 0;
    if (!trendOn) {
      return heldQty > 0n
        ? [{ side: "sell", symbol, qty: heldQty, max_slippage_bps: 150 } as OrderInput]
        : [];
    }
    // Full weight cap in calm tape, half when hourly vol > 1%.
    let target = (state.equity * BigInt(state.hello.caps.max_weight_bps)) / 10000n;
    if (vol > 0.01) target /= 2n;
    const held = state.value(symbol, heldQty);
    // Only top up on a 3-bar cadence and when meaningfully under
    // target, so a rejected/partial fill is not chased every bar.
    if (batch.seq % 3 !== 0 || held > (target * 4n) / 5n) return [];
    let spend = target - held;
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    if (spend > state.cash) spend = state.cash;
    if (spend < 5_000_000n) return [];
    return [{ side: "buy", symbol, notional_quote_units: spend, max_slippage_bps: 150 }];
  },
});
