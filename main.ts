// Token launch radar — entrypoint.
//
// Reads the sealed DefiLlama snapshot, scores every rankable pre-token
// protocol with the radar-4 model, and writes the board, the dashboard
// data, the dashboard itself, its screenshots and the dossier the judge
// reads. No network, no clock, no randomness: two runs on the same
// snapshot produce byte-identical output.
//
//   node main.ts [--input <snapshot.json|dir>] [--output <dir>]

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier, PLAIN_NAME } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function snapshotPath(): string {
  const input = argValue('--input') ?? '/input';
  return statSync(input).isDirectory() ? join(input, 'snapshot.json') : input;
}

function outputDir(): string {
  return resolve(argValue('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
}

function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else if (entry.isFile()) cpSync(src, dst);
  }
}

function main(): void {
  const snapshot = parseSnapshot(readFileSync(snapshotPath(), 'utf8'));
  const radar = buildRadar(snapshot);

  const issue = boardIssue(radar.board, snapshot);
  if (issue) {
    console.error(`board refused: ${issue}`);
    process.exit(1);
  }

  const out = outputDir();
  mkdirSync(out, { recursive: true });

  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: radar.board })}\n`);
  writeFileSync(join(out, 'data.js'), dataScript(radar));

  const dashboardSrc = join(here, 'dashboard');
  if (!existsSync(join(dashboardSrc, 'index.html'))) {
    console.error('dashboard/index.html is missing next to main.ts');
    process.exit(1);
  }
  copyTree(dashboardSrc, join(out, 'dashboard'));

  const shotsSrc = join(here, 'screenshots');
  const shots = existsSync(shotsSrc)
    ? readdirSync(shotsSrc).filter((name) => PLAIN_NAME.test(name) && statSync(join(shotsSrc, name)).isFile())
    : [];
  if (shots.length < 3) {
    console.error(`need at least 3 screenshots, found ${shots.length}`);
    process.exit(1);
  }
  copyTree(shotsSrc, join(out, 'screenshots'));

  const dossier = buildDossier(out, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  });
  writeFileSync(join(out, 'dossier.json'), dossier);

  const sources = radar.funnel.peer_sources;
  console.log(
    `radar: ${radar.funnel.protocols} protocols scanned, ${radar.funnel.pre_token} pre-token, ` +
      `${radar.board.length} ranked (watchlist ${radar.funnel.watchlist}/${radar.funnel.watchlist}), ` +
      `priced by category ${sources.category ?? 0} / family ${sources.family ?? 0} / global ${sources.global ?? 0}, ` +
      `${radar.live.length} live-token set aside; dossier ${dossier.length} bytes`,
  );
}

main();
