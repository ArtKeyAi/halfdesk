// Writes the publishable package to out/ and packs it there with `npm pack`. It never publishes: that's the owner's
// step, later. Run after `build` (dist/ must exist).
// - out/package.json: named from src/names.ts's CLI_NAME, with only the two runtime dependencies (esbuild, typescript);
// - out/dist/, README.md, LICENSE (the repo's Apache-2.0);
// - out/THIRD_PARTY_LICENSES.md: every package bundled into dist/cli.mjs, dist/dev-page.js and dist/runtime/runtime.js
//   (found from esbuild metafiles of the same entries), with its licence text. dist/sdk/node_modules keeps each
//   package's own licence file beside its declarations.
// A plain Node script: no shell, so it runs the same on Windows.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = join(root, '..', '..');
const out = join(root, 'out');
const own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const name = /export const CLI_NAME = '([^']+)'/.exec(readFileSync(join(root, 'src', 'names.ts'), 'utf8'))?.[1];
if (!name) throw new Error("Couldn't read CLI_NAME from src/names.ts.");
if (!existsSync(join(root, 'dist', 'cli.mjs'))) throw new Error('dist/ is missing: run the build first (pnpm --filter @halfdesk/cli build).');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'dist'), join(out, 'dist'), { recursive: true });
cpSync(join(root, 'README.md'), join(out, 'README.md'));
cpSync(join(repo, 'LICENSE'), join(out, 'LICENSE'));

const manifest = {
  name,
  version: own.version,
  description: own.description,
  license: own.license,
  // npmjs.com's sidebar shows these as the Homepage, Repository and Issues links.
  homepage: 'https://halfdesk.io',
  repository: { type: 'git', url: 'git+https://github.com/ArtKeyAi/halfdesk.git', directory: 'packages/cli' },
  bugs: { url: 'https://github.com/ArtKeyAi/halfdesk/issues' },
  author: 'ArtKey AI (https://artkey.ai)',
  type: 'module',
  bin: { [name]: 'dist/cli.mjs' },
  engines: own.engines,
  dependencies: own.dependencies,
  files: ['dist', 'README.md', 'LICENSE', 'THIRD_PARTY_LICENSES.md'],
  keywords: ['halfdesk', 'ai-suite', 'agents', 'cli', 'dashboard', 'claude-code', 'codex', 'opencode'],
};
writeFileSync(join(out, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// ---- Third-party licences: what the three bundles hold -----------------------------------------------------------
const entries = [
  { entry: join(root, 'src', 'cli.ts'), platform: 'node', external: ['esbuild', 'typescript'] },
  { entry: join(root, 'src', 'dev', 'page', 'index.ts'), platform: 'browser', external: [] },
  { entry: join(repo, 'packages', 'dashboard', 'src', 'runtime.tsx'), platform: 'browser', external: [] },
];
const packages = new Map();
for (const { entry, platform, external } of entries) {
  if (!existsSync(entry)) continue;
  const { metafile } = await build({ entryPoints: [entry], absWorkingDir: repo, bundle: true, write: false, metafile: true, platform, format: 'esm', external, logLevel: 'silent', loader: { '.css': 'empty' } });
  for (const input of Object.keys(metafile.inputs)) {
    const at = input.lastIndexOf(`node_modules/`);
    if (at < 0) continue;
    const parts = input.slice(at + 'node_modules/'.length).split('/');
    const pkg = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    if (pkg.startsWith('@halfdesk/')) continue;
    const folder = join(repo, input.slice(0, at + 'node_modules/'.length), ...pkg.split('/')).split('/').join(sep);
    if (!packages.has(pkg)) packages.set(pkg, folder);
  }
}
// runtime.js is Vite's build, which reaches packages esbuild's walk above doesn't (react-markdown and its remark and
// micromark family): add the dashboard package's whole production tree. A notice too many is harmless.
const tree = spawnSync('pnpm', ['--filter', '@halfdesk/dashboard', 'list', '--prod', '--depth', 'Infinity', '--json'], { cwd: repo, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
if (tree.status !== 0) throw new Error(`pnpm list failed:\n${tree.stderr}`);
const walk = (dependencies) => {
  for (const [pkg, info] of Object.entries(dependencies ?? {})) {
    if (!pkg.startsWith('@halfdesk/') && info.path && !packages.has(pkg)) packages.set(pkg, info.path);
    walk(info.dependencies);
  }
};
for (const project of JSON.parse(tree.stdout)) walk(project.dependencies);
const notices = [...packages.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([pkg, folder]) => {
  const meta = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  const file = readdirSync(folder).find((entry) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(entry));
  const text = file ? readFileSync(join(folder, file), 'utf8').trim() : `(No licence file in the package; its package.json says ${meta.license}.)`;
  return { pkg, version: meta.version, license: typeof meta.license === 'string' ? meta.license : (meta.license?.type ?? 'unknown'), text };
});
const allowed = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'ISC']);
const unusual = notices.filter((notice) => !allowed.has(notice.license));
writeFileSync(
  join(out, 'THIRD_PARTY_LICENSES.md'),
  [
    `# Third-party licences`,
    '',
    `${name} bundles these packages into dist/cli.mjs, dist/dev-page.js and dist/runtime/runtime.js. The SDK declarations in dist/sdk/node_modules keep each package's own licence file.`,
    '',
    ...notices.flatMap((notice) => [`## ${notice.pkg} ${notice.version} (${notice.license})`, '', '```', notice.text, '```', '']),
  ].join('\n'),
);

const pack = spawnSync('npm', ['pack', '--json'], { cwd: out, encoding: 'utf8', shell: process.platform === 'win32' });
if (pack.status !== 0) throw new Error(`npm pack failed:\n${pack.stderr}`);
const [packed] = JSON.parse(pack.stdout);
console.log(`${packed.filename}: ${packed.entryCount} files, ${(packed.size / 1024 / 1024).toFixed(1)} MB packed, ${(packed.unpackedSize / 1024 / 1024).toFixed(1)} MB unpacked; ${notices.length} bundled packages`);
for (const notice of notices) console.log(`  ${notice.pkg} ${notice.version} ${notice.license}`);
if (unusual.length > 0) console.log(`Licences outside MIT, Apache-2.0, BSD and ISC: ${unusual.map((notice) => `${notice.pkg} (${notice.license})`).join(', ')}`);
