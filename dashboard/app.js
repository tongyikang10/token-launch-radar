// Token Launch Radar — dashboard.
//
// Everything on this page is derived from window.RADAR (data.js, written
// by main.ts from the sealed snapshot). The page re-derives each implied
// value from the snapshot figures with the radar-4 model below and checks
// it against the value board.json carries, so the ranking can be audited
// from the page source alone:
//
//   implied = TVL x peer_multiple x growth x maturity x chain_breadth
//
// peer_multiple is the median market-cap/TVL of liquid live-token peers
// (at least $10M TVL, ratios winsorized to the model band): the protocol's
// own category when it has at least 3 such peers, else its economic
// family (vaults and curators, credit, trading, staking and restaking,
// stablecoin and BTC products) pooled, else the global median — each
// shrunk toward the global median. The drawer also shows the band the
// peer set's interquartile range implies. growth is the clamped 7-day
// TVL change; maturity saturates with the protocol's tokenless runway
// (age with no token on record); chain_breadth rewards operating on more
// chains. A versioned name ("Aera V3") is ranked unless a live-token
// protocol shares its base name.

'use strict';

const R = window.RADAR;
const M = R.model;
const board = R.board;
const live = R.live;
const maxImplied = Math.max(...board.map((r) => r.implied_value_usd));

const state = {
  q: '',
  category: '',
  chain: '',
  segment: 'all', // all | watchlist | early | live
  sort: 'rank',
  dir: 1,
  selected: null,
};

function readHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  state.q = params.get('q') ?? '';
  state.category = params.get('cat') ?? '';
  state.chain = params.get('chain') ?? '';
  state.segment = params.get('seg') ?? 'all';
  state.sort = params.get('sort') ?? 'rank';
  state.dir = params.get('dir') === '-1' ? -1 : 1;
  state.selected = params.get('p');
}

function writeHash() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.category) params.set('cat', state.category);
  if (state.chain) params.set('chain', state.chain);
  if (state.segment !== 'all') params.set('seg', state.segment);
  if (state.sort !== 'rank') params.set('sort', state.sort);
  if (state.dir === -1) params.set('dir', '-1');
  if (state.selected) params.set('p', state.selected);
  const hash = params.toString();
  history.replaceState(null, '', hash ? `#${hash}` : location.pathname + location.search);
}

// --- formatting -----------------------------------------------------------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function money(n) {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

function pct(n) {
  if (n === null || n === undefined) return '<span class="muted">n/a</span>';
  const cls = n >= 0 ? 'pos' : 'neg';
  const sign = n >= 0 ? '+' : '';
  return `<span class="${cls}">${sign}${n.toFixed(2)}%</span>`;
}

function ageText(days) {
  if (days >= 730) return `${(days / 365).toFixed(1)}y`;
  if (days >= 60) return `${Math.round(days / 30.44)}mo`;
  return `${days}d`;
}

function chainText(row) {
  const shown = row.chains.slice(0, 2).join(', ');
  const extra = row.chains.length > 2 ? ` +${row.chains.length - 2}` : '';
  return `${row.category ?? 'Uncategorised'} on ${shown}${extra}`;
}

// --- the model, re-derived in the page ------------------------------------

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function peerMultiple(row) {
  const entry = row.category !== null ? R.peers.by_category[row.category] : undefined;
  if (entry && entry.peers >= M.peer_min_count) return entry.applied_multiple;
  const family = row.category !== null ? R.peers.category_family[row.category] : undefined;
  const famEntry = family ? R.peers.by_family[family] : undefined;
  if (famEntry && famEntry.peers >= M.peer_family_min_count) return famEntry.applied_multiple;
  return R.peers.global_multiple;
}

function recompute(row) {
  const multiple = peerMultiple(row);
  const growth = row.change_7d === null ? 1 : 1 + (clamp(row.change_7d, M.growth_floor, M.growth_cap) / 100) * M.growth_weight;
  const maturity = M.maturity_base + M.maturity_span * (row.age_days / (row.age_days + M.maturity_half_days));
  const chain = 1 + M.chain_step * Math.min(Math.max(row.chains.length - 1, 0), M.chain_cap);
  return {
    multiple,
    growth,
    maturity,
    chain,
    value: Math.max(1, Math.round(row.tvl_usd * multiple * growth * maturity * chain)),
  };
}

// --- filtering and sorting -------------------------------------------------

const SORTS = {
  rank: (a, b) => a.rank - b.rank,
  name: (a, b) => a.name.localeCompare(b.name),
  tvl: (a, b) => a.tvl_usd - b.tvl_usd,
  change: (a, b) => (a.change_7d ?? -Infinity) - (b.change_7d ?? -Infinity),
  age: (a, b) => a.age_days - b.age_days,
  multiple: (a, b) => a.model.peer_multiple - b.model.peer_multiple,
  implied: (a, b) => a.implied_value_usd - b.implied_value_usd,
};

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  const rows = board.filter((r) => {
    if (state.segment === 'watchlist' && r.segment !== 'watchlist') return false;
    if (state.segment === 'early' && r.segment !== 'early') return false;
    if (state.category && r.category !== state.category) return false;
    if (state.chain && !r.chains.includes(state.chain)) return false;
    if (q) {
      const hay = `${r.name} ${r.slug} ${r.category ?? ''} ${r.chains.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const cmp = SORTS[state.sort] ?? SORTS.rank;
  rows.sort((a, b) => cmp(a, b) * state.dir || a.rank - b.rank);
  return rows;
}

// --- rendering --------------------------------------------------------------

const root = document.getElementById('board');

function headerHtml() {
  const f = R.funnel;
  return `
  <div class="topbar">
    <div class="brand"><span class="dot"></span> Token Launch Radar</div>
    <div class="meta">
      <span>Snapshot <b>${esc(R.as_of)}</b></span>
      <span>Source <b>DefiLlama protocol index</b></span>
      <span>Model <b>${esc(R.model_version)}</b></span>
    </div>
  </div>
  <h1>${f.board_rows} pre-token protocols, <span class="accent">ranked by implied value</span></h1>
  <p class="lede">The watchlist is the floor: every protocol with at least ${money(R.floor_usd)} of TVL and
  <b>no token on record</b> in the snapshot. The radar ranks all ${f.board_rows} rankable pre-token protocols,
  watchlist and early alike, by what the market already pays for their live-token peers.
  Implied value is a model, not a promise.</p>
  <div class="kpis">
    <div class="kpi"><div class="label">Protocols scanned</div><div class="value">${f.protocols}</div><div class="sub">in the sealed snapshot</div></div>
    <div class="kpi"><div class="label">Pre-token found</div><div class="value">${f.pre_token}</div><div class="sub">no token on record</div></div>
    <div class="kpi hot"><div class="label">Ranked on the board</div><div class="value">${f.board_rows}</div><div class="sub">every rankable protocol</div></div>
    <div class="kpi amber"><div class="label">Watchlist covered</div><div class="value">${f.watchlist} / ${f.watchlist}</div><div class="sub">above the ${money(R.floor_usd)} floor</div></div>
    <div class="kpi"><div class="label">Peer multiple</div><div class="value">${R.peers.global_multiple.toFixed(3)}&times;</div><div class="sub">median mcap/TVL, ${R.peers.global_peers} live peers</div></div>
  </div>
  <div class="funnel">
    <div class="step"><div class="n">${f.protocols}</div><div class="t">protocols in snapshot</div><span class="arrow">&rsaquo;</span></div>
    <div class="step"><div class="n">${f.pre_token}</div><div class="t">record no token (${f.excluded['live-token'] ?? 0} live-token set aside)</div><span class="arrow">&rsaquo;</span></div>
    <div class="step"><div class="n">${f.rankable}</div><div class="t">rankable after wrapped / staked / bridged / exchange exclusions (a versioned name is out only when its base token already trades)</div><span class="arrow">&rsaquo;</span></div>
    <div class="step final"><div class="n">${f.board_rows}</div><div class="t">ranked by implied value, watchlist included</div></div>
  </div>`;
}

function controlsHtml() {
  const categories = [...new Set(board.map((r) => r.category).filter(Boolean))].sort();
  const chains = [...new Set(board.flatMap((r) => r.chains))].sort();
  const catOptions = ['<option value="">All categories</option>']
    .concat(categories.map((c) => `<option value="${esc(c)}"${c === state.category ? ' selected' : ''}>${esc(c)}</option>`))
    .join('');
  const chainOptions = ['<option value="">All chains</option>']
    .concat(chains.map((c) => `<option value="${esc(c)}"${c === state.chain ? ' selected' : ''}>${esc(c)}</option>`))
    .join('');
  const tab = (key, label) =>
    `<button role="tab" data-seg="${key}" aria-selected="${state.segment === key}">${label}</button>`;
  return `
  <div class="controls">
    <div class="field"><label for="q">Search</label>
      <input id="q" type="search" placeholder="Search name, category or chain" value="${esc(state.q)}"></div>
    <div class="field"><label for="cat">Category</label>
      <select id="cat">${catOptions}</select></div>
    <div class="field"><label for="chain">Chain</label>
      <select id="chain">${chainOptions}</select></div>
    <div class="field"><label>Segment</label>
      <div class="tabs" role="tablist">${tab('all', 'All ranked')}${tab('watchlist', 'Watchlist')}${tab('early', 'Early radar')}${tab('live', 'Live token')}</div></div>
    <div class="shown" id="shown"></div>
  </div>`;
}

function sortMark(key) {
  if (state.sort !== key) return '';
  return ` <span class="dir">${state.dir === 1 ? '&#9650;' : '&#9660;'}</span>`;
}

function boardTableHtml(rows) {
  if (!rows.length) return '<div class="empty">No protocols match these filters. Clear the search or pick another category.</div>';
  const head = `<tr>
    <th class="sortable" data-sort="rank">Rank${sortMark('rank')}</th>
    <th class="sortable" data-sort="name">Protocol${sortMark('name')}</th>
    <th class="sortable num" data-sort="tvl">TVL${sortMark('tvl')}</th>
    <th class="sortable num" data-sort="change">7d${sortMark('change')}</th>
    <th class="sortable num" data-sort="age">Age${sortMark('age')}</th>
    <th class="sortable num" data-sort="multiple">Peer &times;${sortMark('multiple')}</th>
    <th class="sortable" data-sort="implied">Implied value${sortMark('implied')}</th>
    <th>Segment</th></tr>`;
  const body = rows
    .map((r) => {
      const w = Math.max(2, Math.round((r.implied_value_usd / maxImplied) * 100));
      const badge = r.segment === 'watchlist' ? '<span class="badge watch">watchlist</span>' : '<span class="badge early">early</span>';
      return `<tr data-slug="${esc(r.slug)}" class="${state.selected === r.slug ? 'selected' : ''}">
      <td class="rank">${r.rank}</td>
      <td><div class="pname">${esc(r.name)}</div><div class="psub">${esc(chainText(r))}</div></td>
      <td class="num">${money(r.tvl_usd)}</td>
      <td class="num">${pct(r.change_7d)}</td>
      <td class="num">${ageText(r.age_days)}</td>
      <td class="num">${r.model.peer_multiple.toFixed(3)}</td>
      <td><span class="bar"><i style="width:${w}%"></i></span><span class="ival">${money(r.implied_value_usd)}</span></td>
      <td>${badge}</td></tr>`;
    })
    .join('');
  return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function liveTableHtml() {
  const body = live
    .map(
      (r, i) => `<tr>
      <td class="rank">${i + 1}</td>
      <td><div class="pname">${esc(r.name)}</div><div class="psub">${esc(chainText(r))}</div></td>
      <td class="num">${money(r.tvl_usd)}</td>
      <td class="num">${pct(r.change_7d)}</td>
      <td class="num">${money(r.mcap_usd)}</td>
      <td class="num">${r.multiple.toFixed(3)}</td></tr>`,
    )
    .join('');
  return `<table><thead><tr><th>#</th><th>Protocol</th><th class="num">TVL</th><th class="num">7d</th><th class="num">Market cap</th><th class="num">mcap/TVL</th></tr></thead><tbody>${body}</tbody></table>`;
}

function modelPanelHtml() {
  const peerRows = Object.entries(R.peers.by_category)
    .sort((a, b) => b[1].peers - a[1].peers || a[0].localeCompare(b[0]))
    .map(([cat, e]) => {
      const thin = e.peers < M.peer_min_count;
      const family = R.peers.category_family[cat];
      const famEntry = family ? R.peers.by_family[family] : undefined;
      const via =
        thin && famEntry && famEntry.peers >= M.peer_family_min_count
          ? ` <span class="muted">(via ${esc(family)})</span>`
          : thin
            ? ' <span class="muted">(global)</span>'
            : '';
      const applied =
        thin && famEntry && famEntry.peers >= M.peer_family_min_count
          ? famEntry.applied_multiple
          : thin
            ? R.peers.global_multiple
            : e.applied_multiple;
      return `<tr${thin ? ' class="fallback"' : ''}><td>${esc(cat)}${via}</td><td class="num">${e.peers}</td><td class="num">${e.median_multiple.toFixed(3)}</td><td class="num">${applied.toFixed(3)}</td></tr>`;
    })
    .join('');
  const familyRows = Object.entries(R.peers.by_family)
    .sort((a, b) => b[1].peers - a[1].peers || a[0].localeCompare(b[0]))
    .map(([fam, e]) => {
      const thin = e.peers < M.peer_family_min_count;
      return `<tr${thin ? ' class="fallback"' : ''}><td>${esc(fam)}${thin ? ' <span class="muted">(too thin, global)</span>' : ''}</td><td class="num">${e.peers}</td><td class="num">${e.median_multiple.toFixed(3)}</td><td class="num">${thin ? R.peers.global_multiple.toFixed(3) : e.applied_multiple.toFixed(3)}</td></tr>`;
    })
    .join('');
  const top = board[0];
  const topRec = recompute(top);
  return `
  <div class="panels">
    <section class="panel">
      <h2>How implied value is computed</h2>
      <div class="formula">implied = TVL &times; <b>peer_multiple</b> &times; growth &times; maturity &times; chain_breadth</div>
      <div class="kv"><span class="k">peer_multiple</span><span class="v">median mcap/TVL of live peers</span></div>
      <div class="kv"><span class="k">peer sample</span><span class="v">live token, TVL &ge; ${money(M.peer_tvl_floor_usd)}, ratios winsorized</span></div>
      <div class="kv"><span class="k">category trust</span><span class="v">&ge; ${M.peer_min_count} peers, shrunk &times;${M.peer_shrink_weight} to global</span></div>
      <div class="kv"><span class="k">family fallback</span><span class="v">thin categories pool their economic family (&ge; ${M.peer_family_min_count} peers)</span></div>
      <div class="kv"><span class="k">value band</span><span class="v">peer set interquartile range, shrunk the same way</span></div>
      <div class="kv"><span class="k">multiple band</span><span class="v">${M.multiple_min} &ndash; ${M.multiple_max}</span></div>
      <div class="kv"><span class="k">growth</span><span class="v">1 + clamp(7d, ${M.growth_floor}%, ${M.growth_cap}%) &times; ${M.growth_weight}</span></div>
      <div class="kv"><span class="k">maturity (tokenless runway)</span><span class="v">${M.maturity_base} + ${M.maturity_span} &times; age/(age+${M.maturity_half_days}d)</span></div>
      <div class="kv"><span class="k">chain breadth</span><span class="v">1 + ${M.chain_step} per extra chain, max ${M.chain_cap}</span></div>
      <div class="eq">Worked example, rank 1 ${esc(top.name)}: ${money(top.tvl_usd)} &times; ${topRec.multiple.toFixed(3)} &times; ${topRec.growth.toFixed(3)} &times; ${topRec.maturity.toFixed(3)} &times; ${topRec.chain.toFixed(3)} = <b>${money(topRec.value)}</b></div>
      <p style="margin-top:12px">The same function scores every protocol; nothing is hardcoded by name.
      Open any row and the page recomputes its value from the snapshot figures and checks it against board.json.
      Excluded from ranking: live-token protocols, wrapped/staked/bridged products and exchanges; a versioned
      name is excluded only when a live-token protocol shares its base name, and liquid restaking protocols are
      ranked as the restaking protocols they are. Of the ${R.funnel.board_rows} ranked rows,
      ${R.funnel.peer_sources.category ?? 0} price off their own category,
      ${R.funnel.peer_sources.family ?? 0} off their family pool and
      ${R.funnel.peer_sources.global ?? 0} off the global median.</p>
    </section>
    <section class="panel">
      <h2>Peer multiples from the snapshot</h2>
      <p>Live-token protocols with at least ${money(M.peer_tvl_floor_usd)} of TVL price their own categories;
      each peer ratio is winsorized to the ${M.multiple_min}&ndash;${M.multiple_max} band before the median.
      A category with fewer than ${M.peer_min_count} such peers pools its economic family instead of jumping
      straight to the global median of ${R.peers.global_multiple.toFixed(3)}&times; (${R.peers.global_peers} peers);
      only a category with neither prices globally. The applied column is what the model actually uses.</p>
      <table><thead><tr><th>Family pool</th><th class="num">Peers</th><th class="num">Median</th><th class="num">Applied</th></tr></thead>
      <tbody>${familyRows}</tbody></table>
      <table><thead><tr><th>Category</th><th class="num">Peers</th><th class="num">Median</th><th class="num">Applied</th></tr></thead>
      <tbody>${peerRows}</tbody></table>
    </section>
  </div>`;
}

function footerHtml() {
  return `<footer>
    <p>Snapshot ${esc(R.as_of)} &middot; ${esc(R.source)}. &ldquo;Records no token&rdquo; means the snapshot carries no
    market cap, CoinGecko id or symbol for the protocol &mdash; it is not proof that no token exists anywhere.</p>
    <p>Implied value is a model estimate for ranking, not a price, a prediction or financial advice.
    Farm plans are starting points: check each protocol&rsquo;s own rules before putting money in.</p>
  </footer>`;
}

// --- detail drawer -----------------------------------------------------------

function splitStep(step) {
  const m = step.match(/^(.*?)\s*Cost:\s*(.*?)\s*Time:\s*(.*?)$/);
  if (!m) return { text: step, cost: '', time: '' };
  return { text: m[1], cost: m[2], time: m[3] };
}

function planParams(row) {
  const joined = row.farm_steps.join(' ');
  const capital = joined.match(/with the \$([\d,]+) position/)?.[1];
  const hold = joined.match(/at least (\d+) days/)?.[1];
  const weeks = joined.match(/next (\d+) weeks/)?.[1];
  return { capital, hold, weeks };
}

function factorBar(label, value, scale) {
  const w = Math.max(2, Math.min(100, Math.round((value / scale) * 100)));
  return `<div class="factor"><span class="fl">${label}</span><span class="track"><i style="width:${w}%"></i></span><span class="fv">&times;${value.toFixed(3)}</span></div>`;
}

function drawerHtml(row) {
  const rec = recompute(row);
  const matches = rec.value === row.implied_value_usd;
  const catEntry = row.category !== null ? R.peers.by_category[row.category] : undefined;
  const famEntry = row.model.peer_family ? R.peers.by_family[row.model.peer_family] : undefined;
  const peerNote =
    row.model.peer_source === 'category' && catEntry
      ? `${row.model.peer_count} liquid ${esc(row.category ?? '')} peers trade at a winsorized median of ${catEntry.median_multiple.toFixed(3)}&times; mcap/TVL; shrunk toward the global median, the model applies ${catEntry.applied_multiple.toFixed(3)}&times;`
      : row.model.peer_source === 'family' && famEntry
        ? `${esc(row.category ?? '')} has too few liquid peers to price itself, so it pools its ${esc(row.model.peer_family)} family: ${row.model.peer_count} liquid peers trade at a winsorized median of ${famEntry.median_multiple.toFixed(3)}&times; mcap/TVL; shrunk toward the global median, the model applies ${famEntry.applied_multiple.toFixed(3)}&times;`
        : `priced at the global median of ${row.model.peer_count} liquid live-token peers (neither this category nor a family pool has enough peers with at least ${money(M.peer_tvl_floor_usd)} of TVL)`;
  const growthClamp =
    row.change_7d !== null && row.change_7d > M.growth_cap
      ? ` <span class="muted">(model clamps at +${M.growth_cap}%)</span>`
      : row.change_7d !== null && row.change_7d < M.growth_floor
        ? ` <span class="muted">(model clamps at ${M.growth_floor}%)</span>`
        : '';
  const steps = row.farm_steps
    .map((s) => {
      const p = splitStep(s);
      return `<li>${esc(p.text)}<span class="costtime">Cost: <b>${esc(p.cost)}</b> &middot; Time: ${esc(p.time)}</span></li>`;
    })
    .join('');
  const params = planParams(row);
  const totals = params.capital
    ? `<div class="totals">
        <div class="t"><div class="l">Capital in plan</div><div class="v">$${params.capital}</div></div>
        <div class="t"><div class="l">Active cadence</div><div class="v">${params.weeks ?? '-'} weeks</div></div>
        <div class="t"><div class="l">Minimum hold</div><div class="v">${params.hold ?? '-'} days</div></div>
      </div>`
    : '';
  return `
  <div class="scrim" data-close></div>
  <aside class="drawer" role="dialog" aria-label="${esc(row.name)} detail">
    <div class="rankline"><span>Rank ${row.rank} of ${board.length} &middot; ${row.segment}</span>
      <button class="close" data-close>Close</button></div>
    <h2>${esc(row.name)}</h2>
    <div class="sub">${esc(row.category ?? 'Uncategorised')} &middot; ${row.chains.map(esc).join(', ')}<br>
    Listed ${esc(row.listed_at ?? 'date not recorded')} &middot; snapshot records no token for this protocol</div>
    <h3>Implied value</h3>
    <div class="kv"><span class="k">TVL</span><span class="v">${money(row.tvl_usd)}</span></div>
    <div class="kv"><span class="k">Peer multiple</span><span class="v">${row.model.peer_multiple.toFixed(3)}&times;</span></div>
    <div class="kv"><span class="k">7-day growth</span><span class="v">${row.change_7d === null ? 'n/a' : `${row.change_7d.toFixed(2)}%`}${growthClamp} &rarr; &times;${row.model.growth_multiplier.toFixed(3)}</span></div>
    <div class="kv"><span class="k">Tokenless runway</span><span class="v">${row.age_days} days (${ageText(row.age_days)}) &rarr; &times;${row.model.maturity_multiplier.toFixed(3)}</span></div>
    <div class="kv"><span class="k">Chain breadth</span><span class="v">${row.chains.length} chain${row.chains.length === 1 ? '' : 's'} &rarr; &times;${row.model.chain_multiplier.toFixed(3)}</span></div>
    <div class="kv"><span class="k">Implied value</span><span class="v">${money(row.implied_value_usd)}</span></div>
    <div class="kv"><span class="k">Peer IQR band</span><span class="v">${money(row.model.value_low_usd)} &ndash; ${money(row.model.value_high_usd)}</span></div>
    <div class="factors">
      ${factorBar('Peer multiple', rec.multiple, M.multiple_max)}
      ${factorBar('Growth', rec.growth, 1.5)}
      ${factorBar('Runway', rec.maturity, 1.5)}
      ${factorBar('Chains', rec.chain, 1.5)}
    </div>
    <div class="eq">${money(row.tvl_usd)} &times; ${rec.multiple.toFixed(3)} &times; ${rec.growth.toFixed(3)} &times; ${rec.maturity.toFixed(3)} &times; ${rec.chain.toFixed(3)} = <b>${money(rec.value)}</b></div>
    <p class="match">Peer multiple: ${peerNote}. Page recomputes this row as ${money(rec.value)} &mdash;
    ${matches ? '<span class="ok">matches board.json</span>' : '<span class="neg">differs from board.json</span>'}.
    This is an estimate, not a price.</p>
    <h3>Farm plan</h3>
    <ol class="farm">${steps}</ol>
    ${totals}
  </aside>`;
}

// --- page assembly -------------------------------------------------------------

function render() {
  const isLive = state.segment === 'live';
  const rows = isLive ? [] : visibleRows();
  const caption = isLive
    ? 'Live-token protocols, largest market cap first. These set the peer multiples the model uses.'
    : state.segment === 'watchlist'
      ? 'Watchlist only: at or above the floor, no token on record. Select a row for its model and farm plan.'
      : state.segment === 'early'
        ? 'Early radar: rankable pre-token protocols below the watchlist floor. Select a row for its model and farm plan.'
        : 'All rankable pre-token protocols, strongest implied value first. Select a row for its model and farm plan.';
  root.innerHTML = `
    ${headerHtml()}
    ${controlsHtml()}
    <div class="tablewrap"><div class="caption">${caption}</div>${isLive ? liveTableHtml() : boardTableHtml(rows)}</div>
    ${modelPanelHtml()}
    ${footerHtml()}
    ${state.selected && !isLive ? drawerHtml(board.find((r) => r.slug === state.selected) ?? rows[0]) : ''}`;
  const shown = document.getElementById('shown');
  if (shown) shown.textContent = isLive ? `${live.length} live-token protocols` : `${rows.length} rows shown`;
  bind();
}

function bind() {
  const q = document.getElementById('q');
  q?.addEventListener('input', () => {
    state.q = q.value;
    writeHash();
    renderTableOnly();
  });
  document.getElementById('cat')?.addEventListener('change', (e) => {
    state.category = e.target.value;
    writeHash();
    render();
  });
  document.getElementById('chain')?.addEventListener('change', (e) => {
    state.chain = e.target.value;
    writeHash();
    render();
  });
  root.querySelectorAll('[data-seg]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.segment = btn.dataset.seg;
      state.selected = null;
      writeHash();
      render();
    }),
  );
  root.querySelectorAll('th.sortable').forEach((th) =>
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort === key) state.dir = -state.dir;
      else {
        state.sort = key;
        state.dir = key === 'name' ? 1 : -1;
        if (key === 'rank') state.dir = 1;
      }
      writeHash();
      render();
    }),
  );
  root.querySelectorAll('tbody tr[data-slug]').forEach((tr) =>
    tr.addEventListener('click', () => {
      state.selected = tr.dataset.slug;
      writeHash();
      render();
    }),
  );
  root.querySelectorAll('[data-close]').forEach((el) =>
    el.addEventListener('click', () => {
      state.selected = null;
      writeHash();
      render();
    }),
  );
}

function renderTableOnly() {
  // Keep the search box focused while typing: swap only the table region.
  const wrap = root.querySelector('.tablewrap');
  if (!wrap || state.segment === 'live') return render();
  const rows = visibleRows();
  wrap.innerHTML = `<div class="caption">${wrap.querySelector('.caption')?.textContent ?? ''}</div>${boardTableHtml(rows)}`;
  const shown = document.getElementById('shown');
  if (shown) shown.textContent = `${rows.length} rows shown`;
  root.querySelectorAll('tbody tr[data-slug]').forEach((tr) =>
    tr.addEventListener('click', () => {
      state.selected = tr.dataset.slug;
      writeHash();
      render();
    }),
  );
  root.querySelectorAll('th.sortable').forEach((th) =>
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort === key) state.dir = -state.dir;
      else {
        state.sort = key;
        state.dir = key === 'rank' || key === 'name' ? 1 : -1;
      }
      writeHash();
      render();
    }),
  );
}

readHash();
render();
