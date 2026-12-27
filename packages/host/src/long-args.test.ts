import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOnPath } from '@halfdesk/agents';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBash } from './bash';
import { ARGS_LIMIT } from './long-args';
import { actionFile, runScript, scriptEnv } from './script';

/** Inputs far past the command line's limit, with each interpreter that's on this machine: compared by hash. */

let root: string;
let folder: string;
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dash-long-')));
  folder = join(root, 'my suite');
  mkdirSync(join(folder, 'scripts'), { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

let count = 0;
async function run(name: string, text: string, args: string[], logFile = join(root, `${count++}.log`)) {
  writeFileSync(join(folder, 'scripts', name), text);
  const result = await runScript({
    folder,
    file: actionFile(folder, `scripts/${name}`),
    args,
    env: scriptEnv({ folder, keys: {}, hasBin: false }),
    logFile,
    signal: new AbortController().signal,
    secrets: () => [],
  });
  return { ...result, lines: () => readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean) };
}

const windows = process.platform === 'win32';
const has = (name: string) => findOnPath(name).some((path) => !/WindowsApps/i.test(path));

/** What breaks a command line or a careless reader: quotes, a trailing backslash, line breaks, scripts' own syntax, non-Latin text, emoji. */
const AWKWARD = 'He said "hi" \\ it\'s \\\\"done\\\\"\r\nمرحبا بالعالم 日本語 Ελληνικά 🎉👩‍💻\t%PATH% $HOME `id` $(ls) & | > * ? {{x}}\n';
const textOf = (bytes: number) => `- ${AWKWARD.repeat(Math.ceil(bytes / Buffer.byteLength(AWKWARD)))}\\`;
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const NODE = "import { createHash } from 'node:crypto';\nfor (const arg of process.argv.slice(2)) console.log(createHash('sha256').update(arg).digest('hex'));\n";
const PYTHON = "import hashlib, sys\nif __name__ == '__main__':\n    for arg in sys.argv[1:]: print(hashlib.sha256(arg.encode('utf-8')).hexdigest())\n";
const BASH = '#!/usr/bin/env bash\nset -euo pipefail\n[[ "${BASH_SOURCE[0]}" == "$0" ]]\nfor arg in "$@"; do printf %s "$arg" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-64; done\n';
const POWERSHELL =
  'param([string]$Text, [string]$Empty, [Parameter(ValueFromRemainingArguments = $true)]$Rest)\nforeach ($Item in @($Text, $Empty) + $Rest) { -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$Item)) | ForEach-Object { $_.ToString("x2") }) }\n';

const scripts: Array<{ name: string; text: string; runs: boolean }> = [
  { name: 'main.mjs', text: NODE, runs: true },
  { name: 'main.ts', text: NODE.replace('for (const arg of', 'const args: string[] = process.argv.slice(2);\nfor (const arg of').replace('of process.argv.slice(2)', 'of args'), runs: Boolean(process.features.typescript) },
  { name: 'main.py', text: PYTHON, runs: has(windows ? 'python' : 'python3') },
  { name: 'uv.py', text: `# /// script\n# requires-python = ">=3.8"\n# dependencies = []\n# ///\n${PYTHON}`, runs: has('uv') },
  { name: 'main.sh', text: BASH, runs: findBash() !== null },
  { name: 'main.ps1', text: POWERSHELL, runs: has(windows ? 'powershell' : 'pwsh') },
];

describe('arguments longer than the command line', () => {
  it.concurrent.each(scripts.filter((script) => script.runs))('reach $name whole and unchanged', { timeout: 60_000 }, async ({ name, text }) => {
    for (const bytes of [200_000, 1_000_000]) {
      const args = [textOf(bytes), '', 'last one'];
      const result = await run(name, text, args);
      expect(result).toMatchObject({ ok: true, code: 0, error: null });
      expect(result.lines()).toEqual(args.map(hash));
    }
  });

  it.runIf(has(windows ? 'powershell' : 'pwsh'))('bind to a PowerShell parameter by its name, and keep the exit code', { timeout: 30_000 }, async () => {
    const text = textOf(200_000);
    const result = await run('named.ps1', 'param([int]$Size, [string]$Text, [switch]$Fast)\nWrite-Output "$($Text.Length -eq $Size) $Fast"\nexit 3\n', ['-Fast', '-Size', String(text.length), '-Text', text]);
    expect(result).toMatchObject({ ok: false, code: 3, summary: 'True True' });
  });

  it("don't reach what the script starts itself", async () => {
    const script =
      "import { fork } from 'node:child_process';\nimport { Worker, isMainThread } from 'node:worker_threads';\nimport { fileURLToPath } from 'node:url';\nconst me = fileURLToPath(import.meta.url);\nif (process.argv[2] === 'child' || !isMainThread) console.log(isMainThread ? 'fork' : 'worker', process.argv.length);\nelse { fork(me, ['child']); new Worker(me); }\n";
    const result = await run('starts.mjs', script, [textOf(200_000), 'x']);
    expect(result.lines().sort()).toEqual(['fork 3', 'worker 2']);
  });

  it('are refused in one sentence past what a script can take', async () => {
    expect(await run('big.mjs', NODE, ['x'.repeat(ARGS_LIMIT + 1)])).toMatchObject({ ok: false, error: 'The inputs are too long: an action takes at most 5 MB of text.' });
    expect(await run('null.mjs', NODE, ['a\0b'])).toMatchObject({ ok: false, error: expect.stringContaining('null character') });
    expect(await run('tool.exe', '', ['x'.repeat(200_000)])).toMatchObject({ ok: false, error: expect.stringMatching(/^The inputs are too long for tool\.exe: /) });
    if (windows) expect(await run('old.cmd', '@echo off\r\n', ['x'.repeat(9_000)])).toMatchObject({ ok: false, error: expect.stringContaining('gives a batch file at most') });
  });
});

it("a log that can't be written never fails the script or the process", async () => {
  // A folder where the log should be: opening it fails after the script started.
  const logFile = join(root, 'taken.log');
  mkdirSync(logFile);
  expect(await run('fine.mjs', "console.log('fine');\n", [], logFile)).toMatchObject({ ok: true, summary: 'fine' });
});
