// Wallet connection and trading. Non-custodial: the user's wallet signs two one-time approvals
// (an API "agent" key that can trade but never withdraw, and the builder fee cap). The agent key
// is generated and kept only in this browser's localStorage.
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { createWalletClient, custom, type WalletClient } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { formatPrice, formatSize, marketPrice, parsePosition, type Position } from "./lib";

export const BUILDER = ((import.meta.env.VITE_BUILDER_ADDRESS as string) || "").toLowerCase() as `0x${string}` | "";
export const BUILDER_FEE = 40; // tenths of a basis point: 40 = 0.04% of notional
export const MAX_FEE_RATE = "0.05%";
const AGENT_NAME = "whalemirror";

const transport = new HttpTransport();
export const info = new InfoClient({ transport });

type Meta = { name: string; szDecimals: number; maxLeverage: number; index: number };
let metaCache: Map<string, Meta> | null = null;

export async function getMeta(): Promise<Map<string, Meta>> {
  if (metaCache) return metaCache;
  const m = await info.meta();
  metaCache = new Map(m.universe.map((u: any, index: number) => [u.name, { name: u.name, szDecimals: u.szDecimals, maxLeverage: u.maxLeverage, index }]));
  return metaCache;
}

export async function getPositions(user: string): Promise<{ accountValue: number; withdrawable: number; positions: Position[] }> {
  const st: any = await info.clearinghouseState({ user: user as `0x${string}` });
  return {
    accountValue: Number(st.marginSummary?.accountValue || 0),
    withdrawable: Number(st.withdrawable || 0),
    positions: (st.assetPositions || []).map(parsePosition).filter((p: Position) => p.szi !== 0),
  };
}

// ---------- wallet ----------

declare global { interface Window { ethereum?: any } }

export const session: { address: `0x${string}` | null; wallet: WalletClient | null } = { address: null, wallet: null };

export function hasWallet(): boolean {
  return typeof window !== "undefined" && !!window.ethereum;
}

export async function connect(): Promise<`0x${string}`> {
  if (!window.ethereum) throw new Error("No wallet found. Install Rabby or MetaMask, then reload.");
  const [addr] = await window.ethereum.request({ method: "eth_requestAccounts" });
  session.address = String(addr).toLowerCase() as `0x${string}`;
  session.wallet = createWalletClient({ account: session.address, transport: custom(window.ethereum) });
  window.ethereum.on?.("accountsChanged", () => location.reload());
  return session.address;
}

function agentKeyName(addr: string) {
  return `wm_agent_${addr}`;
}

function getAgent(addr: string): PrivateKeyAccount | null {
  const k = localStorage.getItem(agentKeyName(addr));
  return k ? privateKeyToAccount(k as `0x${string}`) : null;
}

/** Is one-click trading set up for this user (agent approved on-chain + builder fee approved)? */
export async function tradingStatus(): Promise<{ agent: boolean; builder: boolean }> {
  const addr = session.address;
  if (!addr) return { agent: false, builder: false };
  const agent = getAgent(addr);
  let agentOk = false;
  if (agent) {
    const extra: any[] = await info.extraAgents({ user: addr });
    agentOk = extra.some((a) => String(a.address).toLowerCase() === agent.address.toLowerCase() && (!a.validUntil || a.validUntil > Date.now()));
  }
  let builderOk = true;
  if (BUILDER) {
    const max = await info.maxBuilderFee({ user: addr, builder: BUILDER });
    builderOk = Number(max) >= BUILDER_FEE;
  }
  return { agent: agentOk, builder: builderOk };
}

/** Two wallet signatures: approve our in-browser agent, then the builder fee cap. */
export async function enableTrading(): Promise<void> {
  if (!session.address || !session.wallet) throw new Error("Connect your wallet first.");
  const master = new ExchangeClient({ transport, wallet: session.wallet as any });
  const st = await tradingStatus();
  if (!st.agent) {
    const key = generatePrivateKey();
    const acct = privateKeyToAccount(key);
    await master.approveAgent({ agentAddress: acct.address, agentName: AGENT_NAME });
    localStorage.setItem(agentKeyName(session.address), key);
  }
  if (BUILDER && !st.builder) {
    await master.approveBuilderFee({ maxFeeRate: MAX_FEE_RATE, builder: BUILDER });
  }
}

function agentClient(): ExchangeClient {
  if (!session.address) throw new Error("Connect your wallet first.");
  const agent = getAgent(session.address);
  if (!agent) throw new Error("Enable one-click trading first.");
  return new ExchangeClient({ transport, wallet: agent });
}

const builderField = () => (BUILDER ? { builder: { b: BUILDER as `0x${string}`, f: BUILDER_FEE } } : {});

export type OrderResult = { filledSz: string; avgPx: string } | { resting: true } | { error: string };

function parseStatus(res: any): OrderResult {
  const s = res?.response?.data?.statuses?.[0];
  if (s?.filled) return { filledSz: s.filled.totalSz, avgPx: s.filled.avgPx };
  if (s?.resting) return { resting: true };
  return { error: s?.error || "Order not filled" };
}

/** Open (or add to) a position with an aggressive IOC order, like the official "market" button. */
export async function marketOpen(coin: string, isLong: boolean, usdSize: number, leverage: number, slippage = 0.01): Promise<OrderResult> {
  const meta = (await getMeta()).get(coin);
  if (!meta) throw new Error(`Unknown market ${coin}`);
  const mids: any = await info.allMids();
  const mid = Number(mids[coin]);
  if (!(mid > 0)) throw new Error(`No price for ${coin}`);
  const sz = formatSize(usdSize / mid, meta.szDecimals);
  if (Number(sz) <= 0) throw new Error("Size too small for this market.");
  const lev = Math.max(1, Math.min(Math.round(leverage), meta.maxLeverage));
  const ex = agentClient();
  await ex.updateLeverage({ asset: meta.index, isCross: true, leverage: lev });
  const res = await ex.order({
    orders: [{ a: meta.index, b: isLong, p: formatPrice(marketPrice(mid, isLong, slippage), meta.szDecimals), s: sz, r: false, t: { limit: { tif: "Ioc" } } }],
    grouping: "na",
    ...builderField(),
  });
  return parseStatus(res);
}

/** Close a whole position with a reduce-only IOC order. */
export async function marketClose(p: Position, slippage = 0.01): Promise<OrderResult> {
  const meta = (await getMeta()).get(p.coin);
  if (!meta) throw new Error(`Unknown market ${p.coin}`);
  const mids: any = await info.allMids();
  const mid = Number(mids[p.coin]);
  const isBuy = p.szi < 0;
  const res = await agentClient().order({
    orders: [{ a: meta.index, b: isBuy, p: formatPrice(marketPrice(mid, isBuy, slippage), meta.szDecimals), s: formatSize(Math.abs(p.szi), meta.szDecimals), r: true, t: { limit: { tif: "Ioc" } } }],
    grouping: "na",
    ...builderField(),
  });
  return parseStatus(res);
}
