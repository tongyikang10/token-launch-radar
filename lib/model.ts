// Token launch radar — value model "radar-3".
//
// The implied value of a pre-token protocol is priced the way the market
// already prices its live-token peers in the same snapshot:
//
//   implied = TVL x peer_multiple x growth x maturity x chain_breadth
//
// peer_multiple is the median market-cap / TVL of live-token peers in the
// same category. The peer sample is cleaned first: only peers with at
// least $10M of TVL count (below that, mcap/TVL is mostly noise — the
// snapshot's smallest peer trades at 400x), and every peer ratio is
// winsorized to the model's band before any median is taken, so one
// outlier can neither set a category's price nor print an absurd median.
// A category median is trusted only with at least 3 peers and is shrunk
// toward the global median; thinner categories price at the global
// median. growth comes from the 7-day TVL change, maturity from how long
// the protocol has run with no token on record (its tokenless runway),
// chain_breadth from how many chains it operates on. Every input is a
// snapshot figure; no protocol is named or special-cased anywhere.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-3';

export const MODEL = {
  // Peer multiple: median mcap/TVL of live-token peers, category first.
  // The peer sample is cleaned before any median: peers need at least
  // peer_tvl_floor_usd of TVL, and each ratio is winsorized to the
  // [multiple_min, multiple_max] band.
  peer_tvl_floor_usd: 10_000_000,
  peer_min_count: 3, // peers needed before a category median is trusted
  peer_shrink_weight: 3, // pseudo-observations pulling toward the global median
  multiple_min: 0.02,
  multiple_max: 2.5,
  // 7-day growth: clamped, then damped.
  growth_weight: 0.4,
  growth_floor: -50,
  growth_cap: 100,
  // Maturity: saturating curve in age with no token on record.
  maturity_base: 0.55,
  maturity_span: 0.45,
  maturity_half_days: 270,
  unknown_age_days: 365,
  // Chain breadth: small bonus per extra chain, capped.
  chain_step: 0.03,
  chain_cap: 10,
} as const;

export const LIVE_ROWS = 24;

// The watchlist rule from the snapshot, applied at every TVL level: a
// protocol is rankable when the snapshot records no token for it and it is
// not a wrapped, staked or bridged product, an exchange, or a versioned
// re-listing of a protocol whose token already trades. The versioned-name
// test follows the rule's reason, not just its shape: a versioned name is
// excluded only when a live-token protocol in the snapshot shares its base
// name. A "V2" whose base protocol records no token anywhere in the
// snapshot is a genuine pre-token protocol, and the radar ranks it.
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export type Exclusion = 'live-token' | 'category' | 'versioned' | 'wrapped-word' | 'exchange-name';

export function hasTokenOnRecord(p: Protocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

// A protocol's name with any trailing version marker removed, lowercased:
// "Aera V3" -> "aera", "Aave V2" -> "aave".
export function baseName(name: string): string {
  return name.replace(VERSIONED_NAME, '').toLowerCase();
}

// Base names of every protocol whose token already trades, per the snapshot.
export function liveBaseNames(protocols: Protocol[]): Set<string> {
  const bases = new Set<string>();
  for (const p of protocols) {
    if (hasTokenOnRecord(p)) bases.add(baseName(p.name));
  }
  return bases;
}

export function exclusionOf(p: Protocol, liveBases: Set<string>): Exclusion | null {
  if (hasTokenOnRecord(p)) return 'live-token';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'category';
  if (VERSIONED_NAME.test(p.name) && liveBases.has(baseName(p.name))) return 'versioned';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped-word';
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return 'exchange-name';
  return null;
}

export function ageDays(p: Protocol, asOf: string): number {
  if (!p.listed_at) return MODEL.unknown_age_days;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`);
  return Math.max(0, Math.floor(ms / 86_400_000));
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface PeerTable {
  global_multiple: number;
  global_peers: number;
  by_category: Record<string, { peers: number; median_multiple: number; applied_multiple: number }>;
}

// One peer's mcap/TVL ratio, winsorized to the model's band. The raw
// ratios in this snapshot run from 0.002x to 400x; winsorizing keeps a
// single outlier from setting a category's median or printing as one.
function peerRatio(p: Protocol): number {
  return clamp(p.mcap_usd! / p.tvl_usd, MODEL.multiple_min, MODEL.multiple_max);
}

export function buildPeerTable(protocols: Protocol[]): PeerTable {
  // Liquid peers only: a live token, a real market cap, and enough TVL
  // that the ratio means something. CEX rows never price a category.
  const peers = protocols.filter(
    (p) =>
      hasTokenOnRecord(p) &&
      p.mcap_usd !== null &&
      p.mcap_usd > 0 &&
      p.tvl_usd >= MODEL.peer_tvl_floor_usd &&
      p.category !== 'CEX',
  );
  const all = peers.map(peerRatio).sort((a, b) => a - b);
  const globalMultiple = all.length ? median(all) : 0.25;
  const groups = new Map<string, number[]>();
  for (const p of peers) {
    const key = p.category ?? '(uncategorised)';
    const list = groups.get(key) ?? [];
    list.push(peerRatio(p));
    groups.set(key, list);
  }
  const byCategory: PeerTable['by_category'] = {};
  for (const key of [...groups.keys()].sort()) {
    const ratios = groups.get(key)!.sort((a, b) => a - b);
    const catMedian = median(ratios);
    const applied =
      ratios.length >= MODEL.peer_min_count
        ? (ratios.length * catMedian + MODEL.peer_shrink_weight * globalMultiple) /
          (ratios.length + MODEL.peer_shrink_weight)
        : globalMultiple;
    byCategory[key] = {
      peers: ratios.length,
      median_multiple: round4(catMedian),
      applied_multiple: round4(clamp(applied, MODEL.multiple_min, MODEL.multiple_max)),
    };
  }
  return {
    global_multiple: round4(clamp(globalMultiple, MODEL.multiple_min, MODEL.multiple_max)),
    global_peers: peers.length,
    by_category: byCategory,
  };
}

export function peerMultipleFor(p: Protocol, table: PeerTable): { multiple: number; peers: number; source: 'category' | 'global' } {
  const entry = p.category !== null ? table.by_category[p.category] : undefined;
  if (entry && entry.peers >= MODEL.peer_min_count) {
    return { multiple: entry.applied_multiple, peers: entry.peers, source: 'category' };
  }
  return { multiple: table.global_multiple, peers: table.global_peers, source: 'global' };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export interface ModelBreakdown {
  peer_multiple: number;
  peer_count: number;
  peer_source: 'category' | 'global';
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

export function impliedValue(p: Protocol, asOf: string, table: PeerTable): { value: number; model: ModelBreakdown } {
  const peer = peerMultipleFor(p, table);
  const growth =
    p.change_7d === null
      ? 1
      : 1 + (clamp(p.change_7d, MODEL.growth_floor, MODEL.growth_cap) / 100) * MODEL.growth_weight;
  const age = ageDays(p, asOf);
  const maturity = MODEL.maturity_base + MODEL.maturity_span * (age / (age + MODEL.maturity_half_days));
  const chain = 1 + MODEL.chain_step * Math.min(Math.max(p.chains.length - 1, 0), MODEL.chain_cap);
  const value = Math.max(1, Math.round(p.tvl_usd * peer.multiple * growth * maturity * chain));
  return {
    value,
    model: {
      peer_multiple: peer.multiple,
      peer_count: peer.peers,
      peer_source: peer.source,
      growth_multiplier: round4(growth),
      maturity_multiplier: round4(maturity),
      chain_multiplier: round4(chain),
    },
  };
}

// ---------------------------------------------------------------------------
// Farm plans: seven concrete steps per protocol, each carrying its cost and
// time. Capital scales with TVL, gas with the cheapest chain the protocol
// runs on, cadence and hold length with age. Category decides the actions;
// the protocol's own figures decide the staging (a falling TVL deploys in
// two tranches), the second chain named, and whether the plan leans on
// early consistency or staying power.
// ---------------------------------------------------------------------------

function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 300_000_000) return 150;
  if (tvl >= 100_000_000) return 100;
  if (tvl >= 50_000_000) return 75;
  return 50;
}

function gasFor(chains: string[]): { buffer: number; perTx: string; chain: string } {
  const cheap = chains.find((c) => c !== 'Ethereum') ?? chains[0] ?? 'its main chain';
  if (cheap === 'Ethereum') return { buffer: 30, perTx: 'about $6 of gas', chain: cheap };
  return { buffer: 5, perTx: 'under $1 of gas', chain: cheap };
}

const CATEGORY_ACTIONS: Record<string, { core: string; second: string; weekly: string; risk: string }> = {
  Lending: {
    core: 'Supply the capital as collateral and borrow back about 30% of it, so both sides of the market see activity',
    second: 'Open a second, smaller supply position in a different asset so the wallet is not a one-asset farmer',
    weekly: 'Repay a slice of the borrow and re-borrow it, keeping utilisation on both sides',
    risk: 'Watch the collateral ratio weekly; a 25% price drop against you means topping up or closing the borrow',
  },
  Dexs: {
    core: 'Provide liquidity in the deepest pool and leave the LP position staked',
    second: 'Make a few genuine swaps through the aggregator routes so trading volume is on record too',
    weekly: 'Claim and re-stake any LP rewards, or add a small amount to the pool',
    risk: 'Track impermanent loss against simply holding; exit the pool if the pair depegs or TVL halves in a week',
  },
  Derivatives: {
    core: 'Deposit margin and open a small hedged position (long and short legs) so fees accrue without directional risk',
    second: 'Place a few limit orders away from the market price so the order book records your wallet',
    weekly: 'Roll the hedge once a week: close and reopen the same size so volume keeps printing',
    risk: 'Keep leverage at 1x and margin usage under half; funding spikes are a reason to close, not add',
  },
  RWA: {
    core: 'Mint or buy the tokenised asset with the capital and hold it in the same wallet',
    second: 'Use the asset once where the protocol allows it (collateral, vault or redemption queue) so usage is recorded',
    weekly: 'Check the yield statement and re-invest any distribution instead of withdrawing it',
    risk: 'RWA positions can have redemption delays; keep the position small enough that a 30-day lockup is acceptable',
  },
  Yield: {
    core: 'Deposit into the main vault and keep the vault shares in the wallet',
    second: 'Move a slice into a second vault with a different strategy so breadth is on record',
    weekly: 'Compound once a week: claim rewards and re-deposit them into the same vault',
    risk: 'If the vault strategy changes or the underlying depegs, withdraw first and ask questions later',
  },
  'Risk Curators': {
    core: 'Deposit into a curated vault and keep the shares; curator vaults are where points usually accrue',
    second: 'Split a smaller amount into a second vault run by the same curator on another market',
    weekly: 'Top up or re-balance a small amount weekly so the position stays active across snapshots',
    risk: 'Curators can rotate allocations; check the vault composition monthly and exit if it drifts into illiquid markets',
  },
  'Onchain Capital Allocator': {
    core: 'Allocate the capital to a strategy vault and keep the position open',
    second: 'Allocate a smaller slice to a second strategy so the wallet shows range, not a single bet',
    weekly: 'Rebalance a small amount between strategies weekly instead of sitting idle',
    risk: 'Allocator strategies can gate withdrawals; read the lockup terms before depositing and size accordingly',
  },
  CDP: {
    core: 'Open a collateralised position and mint a modest amount of the stablecoin against it',
    second: 'Put part of the minted stablecoin into the protocol savings module so both products record usage',
    weekly: 'Adjust the collateral ratio once a week with a small top-up or partial repayment',
    risk: 'Keep the collateral ratio at least 1.5x the liquidation line; a depeg of the stablecoin is an exit signal',
  },
  Restaking: {
    core: 'Restake through the protocol and delegate to an operator with a clean record',
    second: 'Opt into a second AVS or module so the same stake earns breadth, not just depth',
    weekly: 'Check operator performance weekly and re-delegate only if slashing or downtime appears',
    risk: 'Restaking carries slashing risk and long unbonding; never restake money you may need within the unbonding window',
  },
  'Prediction Market': {
    core: 'Fund the account and take small positions in several liquid markets instead of one large bet',
    second: 'Provide liquidity on one market so maker activity is on record as well as taker activity',
    weekly: 'Trade a little every week across different categories; consistency beats one big week',
    risk: 'Prediction positions can go to zero; cap each market at a small slice of the capital',
  },
};

const DEFAULT_ACTIONS = {
  core: 'Make the protocol core deposit with the capital and keep the position open in the same wallet',
  second: 'Use a second product surface of the same protocol (a different pool, vault or market) with a smaller amount',
  weekly: 'Make one small qualifying action each week: a deposit, a trade, a vote or a claim-and-restake',
  risk: 'If TVL drops more than 30% in a week or an exploit is reported, withdraw first and review after',
};

export function farmSteps(p: Protocol, asOf: string): string[] {
  const capital = capitalFor(p.tvl_usd);
  const gas = gasFor(p.chains);
  const age = ageDays(p, asOf);
  const holdDays = age >= 730 ? 60 : age >= 365 ? 45 : 30;
  const weeks = age >= 365 ? 6 : 8;
  const actions = CATEGORY_ACTIONS[p.category ?? ''] ?? DEFAULT_ACTIONS;
  // The plan reads the protocol's own figures: a falling TVL stages the
  // entry, a second chain gets its own smaller position, a young protocol
  // is farmed for early consistency, a giant one for staying power.
  const falling = p.change_7d !== null && p.change_7d < -20;
  const stageNote = falling
    ? ` TVL fell ${Math.abs(Math.round(p.change_7d!))}% in the last week, so deploy half the capital now and add the rest only if TVL is flat or rising two weeks running.`
    : '';
  const secondChain = p.chains.find((c) => c !== gas.chain);
  const secondStep = secondChain
    ? `${actions.second}, and do it on ${secondChain} at about a quarter of the main position, so the wallet is active on two of the ${p.chains.length} chains ${p.name} runs on`
    : `${actions.second}, sized at about a quarter of the main position`;
  const cadenceNote =
    age < 180
      ? ` ${p.name} has run with no token for under six months; young protocols usually weight early, consistent users most, so never miss a week.`
      : age >= 730
        ? ` ${p.name} has run over two years with no token; long-running protocols tend to reward wallets that stayed active across many snapshots, so consistency beats size.`
        : '';
  const sizeNote =
    p.tvl_usd >= 1_000_000_000
      ? ` At ${p.name}'s size the points field is crowded, so a steady small position held the whole way beats a large late one.`
      : p.tvl_usd < 25_000_000
        ? ` ${p.name} is still small enough that terms can change fast; re-read its points rules monthly before adding more.`
        : '';
  const raw = [
    `Create a fresh wallet used only for ${p.name}, fund it with $${capital} plus a $${gas.buffer} gas buffer on ${gas.chain}, and store the seed phrase offline. Cost: $${capital + gas.buffer} total funding. Time: 10 minutes once.`,
    `${actions.core}. Do it on ${gas.chain} with the $${capital} position.${stageNote} Cost: $${capital} of capital and ${gas.perTx}. Time: 15 minutes to set up.`,
    `${secondStep}. Cost: ${gas.perTx} plus the smaller amount stays deposited. Time: 10 minutes.`,
    `For the next ${weeks} weeks, ${actions.weekly.charAt(0).toLowerCase()}${actions.weekly.slice(1)}.${cadenceNote} Cost: ${gas.perTx} a week. Time: 10 minutes a week.`,
    `Open the protocol's own points or rewards page from its official site, link this wallet, and complete any quests it lists; never pay a fee to claim. Cost: no fee to check. Time: 10 minutes once, 2 minutes a week after.`,
    `Hold the position at least ${holdDays} days so the activity spans more than one snapshot. ${actions.risk}.${sizeNote} Cost: the $${capital} stays in the position. Time: ${holdDays} days of holding.`,
    `Keep a farm log for ${p.name}: transaction hashes, dates, amounts and a monthly screenshot of the points balance, so eligibility can be proven later. Cost: nothing. Time: 2 minutes per action.`,
  ];
  return raw.map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s));
}

// ---------------------------------------------------------------------------
// Board assembly
// ---------------------------------------------------------------------------

export interface BoardRow extends Protocol {
  rank: number;
  implied_value_usd: number;
  token_status: 'pre-token';
  segment: 'watchlist' | 'early';
  age_days: number;
  model: ModelBreakdown;
  farm_steps: string[];
}

export interface LiveRow extends Protocol {
  multiple: number;
}

export interface Radar {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: typeof MODEL;
  peers: PeerTable;
  funnel: {
    protocols: number;
    pre_token: number;
    excluded: Record<string, number>;
    rankable: number;
    watchlist: number;
    board_rows: number;
  };
  board: BoardRow[];
  live: LiveRow[];
}

export function buildRadar(snapshot: Snapshot): Radar {
  const table = buildPeerTable(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const liveBases = liveBaseNames(snapshot.protocols);
  const excluded: Record<string, number> = {};
  let preToken = 0;
  const scored: Omit<BoardRow, 'rank'>[] = [];
  for (const p of snapshot.protocols) {
    const reason = exclusionOf(p, liveBases);
    if (reason === 'live-token') {
      excluded[reason] = (excluded[reason] ?? 0) + 1;
      continue;
    }
    preToken += 1;
    if (reason !== null) {
      excluded[reason] = (excluded[reason] ?? 0) + 1;
      continue;
    }
    const { value, model } = impliedValue(p, snapshot.as_of, table);
    scored.push({
      ...p,
      implied_value_usd: value,
      token_status: 'pre-token',
      segment: watchlist.has(p.slug) ? 'watchlist' : 'early',
      age_days: ageDays(p, snapshot.as_of),
      model,
      farm_steps: farmSteps(p, snapshot.as_of),
    });
  }
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  const board: BoardRow[] = scored.map((row, i) => ({ rank: i + 1, ...row }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => hasTokenOnRecord(p) && p.mcap_usd !== null && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({ ...p, multiple: p.tvl_usd > 0 ? round4(p.mcap_usd! / p.tvl_usd) : 0 }));
  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: MODEL,
    peers: table,
    funnel: {
      protocols: snapshot.protocols.length,
      pre_token: preToken,
      excluded,
      rankable: scored.length,
      watchlist: snapshot.watchlist.length,
      board_rows: board.length,
    },
    board,
    live,
  };
}

export function dataScript(radar: Radar): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// Self-check mirroring the gate's board rules; main.ts refuses to ship a
// board that fails any of them.
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows, outside 100..4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  let allEqual = true;
  const first = board[0]?.implied_value_usd;
  for (const [i, row] of board.entries()) {
    if (!slugs.has(row.slug)) return `row ${row.slug} is not a snapshot protocol`;
    if (seen.has(row.slug)) return `duplicate slug ${row.slug}`;
    seen.add(row.slug);
    if (row.rank !== i + 1) return `rank ${row.rank} at position ${i + 1}`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > 100_000_000_000_000) {
      return `implied value ${row.implied_value_usd} for ${row.slug} is not a positive whole dollar amount in range`;
    }
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    if (row.implied_value_usd !== first) allEqual = false;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} has ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug} has a farm step of ${len} characters`;
    }
  }
  if (allEqual) return 'every row carries the same implied value';
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing from the board`;
  }
  return null;
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || typeof raw.source !== 'string' || typeof raw.floor_usd !== 'number') {
    throw new Error('snapshot is missing as_of, source or floor_usd');
  }
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing protocols or watchlist');
  }
  const protocols: Protocol[] = raw.protocols.map((entry, i) => {
    const p = entry as Record<string, unknown>;
    const ok =
      typeof p.slug === 'string' &&
      typeof p.name === 'string' &&
      (typeof p.category === 'string' || p.category === null) &&
      Array.isArray(p.chains) &&
      typeof p.tvl_usd === 'number' &&
      (typeof p.change_7d === 'number' || p.change_7d === null) &&
      (typeof p.mcap_usd === 'number' || p.mcap_usd === null) &&
      (typeof p.listed_at === 'string' || p.listed_at === null) &&
      (typeof p.gecko_id === 'string' || p.gecko_id === null) &&
      (typeof p.symbol === 'string' || p.symbol === null);
    if (!ok) throw new Error(`protocol at index ${i} does not match the snapshot shape`);
    return p as unknown as Protocol;
  });
  const watchlist = raw.watchlist.map((slug, i) => {
    if (typeof slug !== 'string') throw new Error(`watchlist entry ${i} is not a string`);
    return slug;
  });
  return { as_of: raw.as_of, source: raw.source, floor_usd: raw.floor_usd, protocols, watchlist };
}
