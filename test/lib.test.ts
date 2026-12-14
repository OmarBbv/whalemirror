import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPrice, formatSize, selectWhales, consensus, diffPositions, parseLeaderboardRow, parsePosition } from "../src/lib.ts";

test("formatPrice respects 5 sig figs and decimals", () => {
  assert.equal(formatPrice(97123.456, 5), "97123");
  assert.equal(formatPrice(3456.789, 4), "3456.8");
  assert.equal(formatPrice(0.0012345678, 0), "0.001235");
  assert.equal(formatPrice(1.23456, 2), "1.2346");
  assert.equal(formatPrice(123456, 5), "123456");
});

test("formatSize floors to szDecimals", () => {
  assert.equal(formatSize(0.123456, 5), "0.12345");
  assert.equal(formatSize(12.999, 0), "12");
  assert.equal(formatSize(1.5, 2), "1.5");
});

test("leaderboard parse + select", () => {
  const row = { ethAddress: "0xAbC0000000000000000000000000000000000001", accountValue: "500000", displayName: null,
    windowPerformances: [["day", { pnl: "10", roi: "0.01", vlm: "1" }], ["month", { pnl: "50000", roi: "0.1", vlm: "100" }], ["allTime", { pnl: "1", roi: "0", vlm: "1" }]] };
  const w = parseLeaderboardRow(row);
  assert.equal(w.address, "0xabc0000000000000000000000000000000000001");
  assert.equal(w.pnlMonth, 50000);
  assert.equal(selectWhales([w, { ...w, address: "x", accountValue: 1000 }]).length, 1);
});

test("consensus and diff", () => {
  const p = (coin: string, szi: number, v: number) => parsePosition({ position: { coin, szi: String(szi), entryPx: "1", positionValue: String(v), unrealizedPnl: "0", returnOnEquity: "0", liquidationPx: null, leverage: { type: "cross", value: 5 } } });
  const a0 = { address: "a", accountValue: 1, pnlDay: 0, pnlWeek: 0, pnlMonth: 0, pnlAllTime: 0, roiMonth: 0, volumeMonth: 0, positions: [p("BTC", 1, 200000), p("ETH", -10, 300000)] };
  const a1 = { ...a0, positions: [p("BTC", 2, 400000), p("SOL", 100, 150000)] };
  const c = consensus([a1]);
  assert.equal(c[0].coin, "BTC");
  assert.equal(c[0].bias, 1);
  const d = diffPositions([a0], [a1]);
  assert.deepEqual(d.map((x) => `${x.kind}:${x.coin}`).sort(), ["add:BTC", "close:ETH", "open:SOL"]);
});
