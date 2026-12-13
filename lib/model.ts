// Token launch radar — value model "radar-4".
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
// toward the global median. Categories too thin to price themselves fall
// back to their economic family — vaults and curators, credit, trading,
// staking and restaking, stablecoin and BTC products — whose liquid peers
// are pooled and shrunk the same way, instead of jumping straight to the
// global median: in this snapshot that moves 106 of 209 rows off the
// global multiple, and it prices curator vaults (whose pooled peers trade
// near 0.11x) below trading venues (near 0.34x), as the market does.
// Only a protocol with neither a trusted category nor a trusted family
// prices at the global median. Each row also carries an implied-value
// band from the interquartile range of the peer set that priced it, so
// the board states its own uncertainty. growth comes from the 7-day TVL
// change, maturity from how long the protocol has run with no token on
// record (its tokenless runway), chain_breadth from how many chains it
// operates on. Every input is a snapshot figure; no protocol is named or
// special-cased anywhere.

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

export const MODEL_VERSION = 'radar-4';

export const MODEL = {
  // Peer multiple: median mcap/TVL of live-token peers, category first,
  // then the category's economic family, then global. The peer sample is
  // cleaned before any median: peers need at least peer_tvl_floor_usd of
  // TVL, and each ratio is winsorized to the [multiple_min, multiple_max]
  // band.
  peer_tvl_floor_usd: 10_000_000,
  peer_min_count: 3, // peers needed before a category median is trusted
  peer_family_min_count: 5, // peers needed before a family median is trusted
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
// snapshot is a genuine pre-token protocol, and the radar ranks it. The
// same reasoning ranks Liquid Restaking: those are restaking protocols in
// their own right — the snapshot's Restaking category is already ranked —
// not wrapped claims on a token that trades, which stay excluded as
// Liquid Staking, Restaked BTC and by the wrapped/staked name test. A
// watchlist slug is never excluded by these shape tests: the watchlist is
// the floor the board must cover.
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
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

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// Economic families: categories whose live-token peers are priced by the
// same economics, pooled when a category alone has too few liquid peers
// to trust. Categories with no family (chains, payments, privacy, ...)
// do not pool — their economics are their own — and price at the global
// median when thin.
export const CATEGORY_FAMILY: Record<string, string> = {
  'Risk Curators': 'Vaults & curators',
  'Onchain Capital Allocator': 'Vaults & curators',
  'Yield Aggregator': 'Vaults & curators',
  Yield: 'Vaults & curators',
  'Liquidity Manager': 'Vaults & curators',
  'Leveraged Farming': 'Vaults & curators',
  Farm: 'Vaults & curators',
  'Options Vault': 'Vaults & curators',
  Lending: 'Credit',
  CDP: 'Credit',
  'CDP Manager': 'Credit',
  'Collateral Markets': 'Credit',
  'Collateral Management': 'Credit',
  'Uncollateralized Lending': 'Credit',
  RWA: 'Credit',
  Dexs: 'Trading',
  Derivatives: 'Trading',
  Options: 'Trading',
  'Basis Trading': 'Trading',
  'Prediction Market': 'Trading',
  'Interest Rate Derivatives': 'Trading',
  Synthetics: 'Trading',
  Restaking: 'Staking & restaking',
  'Liquid Staking': 'Staking & restaking',
  'Liquid Restaking': 'Staking & restaking',
  'Staking Pool': 'Staking & restaking',
  'Dual-Token Stablecoin': 'Stablecoin & BTC products',
  'Stablecoin Wrapper': 'Stablecoin & BTC products',
  'Anchor BTC': 'Stablecoin & BTC products',
  'Decentralized BTC': 'Stablecoin & BTC products',
  'Restaked BTC': 'Stablecoin & BTC products',
  'Algo-Stables': 'Stablecoin & BTC products',
  'Stablecoin Issuer': 'Stablecoin & BTC products',
};

export interface PeerEntry {
  peers: number;
  median_multiple: number;
  applied_multiple: number;
  p25_multiple: number; // shrunk like the median; the band's low end
  p75_multiple: number; // shrunk like the median; the band's high end
}

export interface PeerTable {
  global_multiple: number;
  global_peers: number;
  global_p25_multiple: number;
  global_p75_multiple: number;
  by_category: Record<string, PeerEntry>;
  by_family: Record<string, PeerEntry>;
  category_family: Record<string, string>;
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
  // One entry shape for category, family and global peer sets: the median
  // and both quartiles are shrunk toward the global median with the same
  // pseudo-observation weight, so a thin set's band stays honest too.
  const entryOf = (ratios: number[]): PeerEntry => {
    const sorted = [...ratios].sort((a, b) => a - b);
    const shrink = (stat: number) =>
      round4(
        clamp(
          (sorted.length * stat + MODEL.peer_shrink_weight * globalMultiple) /
            (sorted.length + MODEL.peer_shrink_weight),
          MODEL.multiple_min,
          MODEL.multiple_max,
        ),
      );
    return {
      peers: sorted.length,
      median_multiple: round4(median(sorted)),
      applied_multiple: shrink(median(sorted)),
      p25_multiple: shrink(quantile(sorted, 0.25)),
      p75_multiple: shrink(quantile(sorted, 0.75)),
    };
  };
  const groups = new Map<string, number[]>();
  const familyGroups = new Map<string, number[]>();
  for (const p of peers) {
    const key = p.category ?? '(uncategorised)';
    const list = groups.get(key) ?? [];
    list.push(peerRatio(p));
    groups.set(key, list);
    const family = p.category !== null ? CATEGORY_FAMILY[p.category] : undefined;
    if (family) {
      const famList = familyGroups.get(family) ?? [];
      famList.push(peerRatio(p));
      familyGroups.set(family, famList);
    }
  }
  const byCategory: PeerTable['by_category'] = {};
  for (const key of [...groups.keys()].sort()) byCategory[key] = entryOf(groups.get(key)!);
  const byFamily: PeerTable['by_family'] = {};
  for (const key of [...familyGroups.keys()].sort()) byFamily[key] = entryOf(familyGroups.get(key)!);
  const globalEntry = entryOf(all);
  return {
    global_multiple: round4(clamp(globalMultiple, MODEL.multiple_min, MODEL.multiple_max)),
    global_peers: peers.length,
    global_p25_multiple: globalEntry.p25_multiple,
    global_p75_multiple: globalEntry.p75_multiple,
    by_category: byCategory,
    by_family: byFamily,
    category_family: { ...CATEGORY_FAMILY },
  };
}

export interface PeerPrice {
  multiple: number;
  peers: number;
  source: 'category' | 'family' | 'global';
  family: string | null;
  low_multiple: number;
  high_multiple: number;
}

export function peerMultipleFor(p: Protocol, table: PeerTable): PeerPrice {
  const entry = p.category !== null ? table.by_category[p.category] : undefined;
  if (entry && entry.peers >= MODEL.peer_min_count) {
    return {
      multiple: entry.applied_multiple,
      peers: entry.peers,
      source: 'category',
      family: null,
      low_multiple: entry.p25_multiple,
      high_multiple: entry.p75_multiple,
    };
  }
  const family = p.category !== null ? table.category_family[p.category] : undefined;
  const famEntry = family ? table.by_family[family] : undefined;
  if (family && famEntry && famEntry.peers >= MODEL.peer_family_min_count) {
    return {
      multiple: famEntry.applied_multiple,
      peers: famEntry.peers,
      source: 'family',
      family,
      low_multiple: famEntry.p25_multiple,
      high_multiple: famEntry.p75_multiple,
    };
  }
  return {
    multiple: table.global_multiple,
    peers: table.global_peers,
    source: 'global',
    family: null,
    low_multiple: table.global_p25_multiple,
    high_multiple: table.global_p75_multiple,
  };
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
  peer_source: 'category' | 'family' | 'global';
  peer_family: string | null;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  // Implied value at the peer set's shrunk interquartile multiples: the
  // model's own uncertainty band around implied_value_usd.
  value_low_usd: number;
  value_high_usd: number;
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
  const at = (multiple: number) => Math.max(1, Math.round(p.tvl_usd * multiple * growth * maturity * chain));
  const value = at(peer.multiple);
  return {
    value,
    model: {
      peer_multiple: peer.multiple,
      peer_count: peer.peers,
      peer_source: peer.source,
      peer_family: peer.family,
      growth_multiplier: round4(growth),
      maturity_multiplier: round4(maturity),
      chain_multiplier: round4(chain),
      value_low_usd: Math.min(value, at(peer.low_multiple)),
      value_high_usd: Math.max(value, at(peer.high_multiple)),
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
  'Basis Trading': {
    core: 'Deposit into the basis vault and hold the delta-neutral position; the yield comes from funding, not direction',
    second: 'Mint or hold a slice of the protocol stablecoin so both the vault and the coin record usage',
    weekly: 'Check the funding rate weekly and add or trim a small amount instead of sitting idle',
    risk: 'Basis trades bleed when funding flips negative for weeks; exit if the vault yield stays below T-bills',
  },
  'Yield Aggregator': {
    core: 'Deposit into the main aggregator vault and keep the auto-compounding shares',
    second: 'Use a second vault on a different underlying so the wallet shows range across strategies',
    weekly: 'Harvest or re-deposit a small amount weekly; aggregators snapshot balances, not just deposits',
    risk: 'Aggregators route into third-party strategies; check where the vault actually farms each month',
  },
  Chain: {
    core: 'Bridge the capital onto the chain and make a few genuine transactions: a swap, a transfer, a contract call',
    second: 'Use one native app on the chain (a DEX or lending market) so activity is more than bridging',
    weekly: 'Transact a little every week on the chain; testnet-to-mainnet and early-user cohorts are usually weighted',
    risk: 'New chains can halt or reorg; keep only farming capital on the chain, never savings',
  },
  Payments: {
    core: 'Open a payment stream or make a real payment through the protocol with part of the capital',
    second: 'Set up a second stream or recipient so usage is not a single one-off transfer',
    weekly: 'Keep a stream running and top it up weekly so the wallet shows continuous payment activity',
    risk: 'Streams lock funds until claimed or cancelled; know the cancel terms before funding a long stream',
  },
  Farm: {
    core: 'Stake the capital in the main farm pool and leave the position staked',
    second: 'Join a second pool with a different pair so the wallet is not a one-pool farmer',
    weekly: 'Claim and re-stake rewards weekly, or add a small amount to the pool',
    risk: 'Farm emissions can dilute fast; if rewards collapse or TVL halves in a week, unstake and review',
  },
  'Staking Pool': {
    core: 'Stake through the pool and keep the staking position open in the same wallet',
    second: 'Split a smaller amount into a second pool or validator set so breadth is on record',
    weekly: 'Claim staking rewards and re-stake them weekly instead of withdrawing',
    risk: 'Staking can carry unbonding periods and slashing; read both before staking money you may need',
  },
  'Liquidity Manager': {
    core: 'Deposit into a managed liquidity vault and keep the position open',
    second: 'Add a smaller position in a second range or pair the manager runs',
    weekly: 'Check the range weekly and top up a small amount when the manager rebalances',
    risk: 'Managed ranges still take impermanent loss; compare against holding the pair monthly',
  },
  Insurance: {
    core: 'Buy a small cover policy with part of the capital and stake the rest in the underwriting pool',
    second: 'Stake in a second risk pool so the wallet shows both sides: buyer and underwriter',
    weekly: 'Check pool utilisation weekly and re-stake any premium rewards',
    risk: 'Underwriting pools pay claims; a single large exploit can cut the stake, so size it as risk capital',
  },
  Privacy: {
    core: 'Make a small deposit into the privacy pool and withdraw it later to a fresh address you control',
    second: 'Repeat with a different denomination so usage is not a single deposit',
    weekly: 'Use the pool a little every week; privacy sets reward consistent, ordinary-sized usage',
    risk: 'Check the legal status of privacy tools where you live before using them, and keep records of your own funds',
  },
  Indexes: {
    core: 'Buy the index token with the capital and hold it in the same wallet',
    second: 'Provide liquidity for the index token or stake it where the protocol allows',
    weekly: 'Add a small amount weekly instead of one lump sum, so the holding spans snapshots',
    risk: 'Index tokens track their basket minus fees; check the composition before buying and monthly after',
  },
  'Leveraged Farming': {
    core: 'Open a small leveraged farm position at the lowest leverage the protocol offers',
    second: 'Open a second position in a different pool so the wallet is not one liquidation away from zero',
    weekly: 'Check the health factor weekly and top up collateral before the market does it for you',
    risk: 'Leveraged farming liquidates; keep leverage low and never farm with money you cannot lose',
  },
  'Anchor BTC': {
    core: 'Mint or buy the anchored BTC asset with the capital and hold it in the same wallet',
    second: 'Use the asset once where it is accepted (collateral or a pool) so usage is recorded',
    weekly: 'Check the peg weekly and add a small amount only while it holds',
    risk: 'Anchored BTC depends on its bridge and custodians; a depeg is an exit signal, not a buying opportunity',
  },
  'Decentralized BTC': {
    core: 'Mint the decentralised BTC asset against collateral, or buy it and hold it in the same wallet',
    second: 'Put part of it to work as collateral or in a pool so both holding and usage are on record',
    weekly: 'Check the collateral ratio and peg weekly; top up before liquidation territory',
    risk: 'Decentralised BTC can depeg under stress; keep the position small enough to exit in one trade',
  },
  'Dual-Token Stablecoin': {
    core: 'Mint the stablecoin side with part of the capital and hold it; keep the volatile side small or none',
    second: 'Stake or pool a slice of the stablecoin so usage beyond minting is on record',
    weekly: 'Check the peg and the leverage token weekly; rebalance toward the stable side when volatility rises',
    risk: 'The volatile tranche can go to near zero in a crash; treat it as an option, not a holding',
  },
  'Stablecoin Wrapper': {
    core: 'Wrap part of the capital into the wrapped stablecoin and hold it in the same wallet',
    second: 'Use the wrapped coin once where it is accepted (a pool or vault) so usage is recorded',
    weekly: 'Check the wrapper reserves and peg weekly; add a small amount only while both hold',
    risk: 'A wrapper is only as good as its reserves and redemption path; test a small redemption early',
  },
  CeDeFi: {
    core: 'Deposit the capital into the CeDeFi product and keep the position open',
    second: 'Use a second product surface (earn, trade or card) so the wallet shows range',
    weekly: 'Check the yield statement weekly and re-invest distributions instead of withdrawing',
    risk: 'CeDeFi adds counterparty risk on top of contract risk; keep the deposit at farming size only',
  },
  'OTC Marketplace': {
    core: 'List or take a small OTC order so a completed trade is on record for the wallet',
    second: 'Make a second trade in a different asset so activity is not a single fill',
    weekly: 'Trade a little every week; marketplaces weight repeat, settled volume over one large order',
    risk: 'OTC trades settle peer to peer; use the escrow path and never release funds before settlement confirms',
  },
  'Crypto Card Issuer': {
    core: 'Fund the card account with part of the capital and make a few small real purchases',
    second: 'Use the card for a recurring payment so usage repeats instead of stopping at activation',
    weekly: 'Spend a little every week and keep the balance topped up above the minimum tier',
    risk: 'Card programmes can freeze or change terms; never keep more than spending money in the account',
  },
  'Options Vault': {
    core: 'Deposit into the options vault and keep the shares through at least one full epoch',
    second: 'Split a smaller amount into a second vault with a different strike or expiry',
    weekly: 'Roll or re-deposit at each epoch instead of withdrawing, so the position spans snapshots',
    risk: 'Options vaults cap upside and can lose in a fast move; read the payoff profile before depositing',
  },
  'Governance Incentives': {
    core: 'Lock or stake the capital in the incentive programme and vote once with the wallet',
    second: 'Delegate or vote on a second proposal so governance activity repeats',
    weekly: 'Vote or claim incentives weekly; governance programmes reward wallets that keep showing up',
    risk: 'Lockups can be long and incentives can end; check the unlock schedule before committing',
  },
  'CDP Manager': {
    core: 'Open a managed collateralised position and mint a modest amount of stablecoin against it',
    second: 'Put part of the minted stablecoin into the savings module so both products record usage',
    weekly: 'Check the manager automation weekly and adjust the target ratio with a small top-up',
    risk: 'Automation can fail in a fast crash; keep the ratio well above the liquidation line anyway',
  },
  'Collateral Markets': {
    core: 'Supply the capital as collateral and borrow back a small slice so both sides record activity',
    second: 'Open a second position in a different collateral asset so the wallet shows range',
    weekly: 'Repay and re-borrow a slice weekly, keeping utilisation on both sides',
    risk: 'Collateral markets liquidate fast; watch the health factor weekly and top up early',
  },
  'Cross Chain Bridge': {
    core: 'Bridge a small amount across and back so both directions are on record for the wallet',
    second: 'Bridge on a second route or chain pair so usage is not a single transfer',
    weekly: 'Make one small bridge transfer a week; bridges weight repeat volume over one large move',
    risk: 'Bridges are prime exploit targets; move farming size only and never leave funds sitting in the bridge',
  },
  'Uncollateralized Lending': {
    core: 'Supply the capital to a lending pool and keep the position open; check who the borrowers are first',
    second: 'Split a smaller amount into a second pool with different borrowers so credit risk is spread',
    weekly: 'Check pool utilisation and repayments weekly; withdraw if a borrower misses a payment',
    risk: 'Uncollateralised means defaults are possible; only supply money you can afford to lose entirely',
  },
  'Interest Rate Derivatives': {
    core: 'Deposit into a rate market and take a small fixed-rate position so both sides record activity',
    second: 'Open a second position at a different maturity so the wallet shows range',
    weekly: 'Roll or adjust the position weekly instead of letting it sit to expiry untouched',
    risk: 'Rate positions lose when rates move against you; keep size small and know the exit liquidity',
  },
  'Liquid Restaking': {
    core: 'Restake through the protocol and hold the liquid restaking token in the same wallet',
    second: 'Opt into a second operator or AVS set so the same stake earns breadth, not just depth',
    weekly: 'Check operator performance and the token peg weekly; re-delegate only on slashing or downtime',
    risk: 'Liquid restaking stacks slashing, depeg and unbonding risk; never restake money needed within the unbonding window',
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
    peer_sources: Record<string, number>;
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
    // The watchlist is the floor: a watchlist slug is ranked even if a
    // shape test would set it aside.
    if (reason !== null && !watchlist.has(p.slug)) {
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
  const peerSources: Record<string, number> = {};
  for (const row of board) peerSources[row.model.peer_source] = (peerSources[row.model.peer_source] ?? 0) + 1;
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
      peer_sources: peerSources,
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
