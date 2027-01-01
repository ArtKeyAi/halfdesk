import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOnPath } from '@halfdesk/agents';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actionFile, binPath, runScript, scriptEnv } from './script';

/** The script executor with each interpreter that's on this machine, in a folder whose path has a space. */

let folder: string;
beforeEach(() => {
  folder = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'dash-script-'))), 'my suite');
  mkdirSync(join(folder, 'scripts'), { recursive: true });
});
afterEach(() => rmSync(join(folder, '..'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

async function run(name: string, text: string, args: string[]) {
  writeFileSync(join(folder, 'scripts', name), text);
  const logFile = join(folder, '..', `${name}.log`);
  const result = await runScript({
    folder,
    file: actionFile(folder, `scripts/${name}`),
    args,
    env: scriptEnv({ folder, keys: { DEMO_KEY: 'demo' }, hasBin: false }),
    logFile,
    signal: new AbortController().signal,
    secrets: () => [],
  });
  return { ...result, log: readFileSync(logFile, 'utf8') };
}

const windows = process.platform === 'win32';
const python = windows ? findOnPath('python').some((path) => !/WindowsApps/i.test(path)) || findOnPath('py').length > 0 : findOnPath('python3').length > 0;

describe('script interpreters', () => {
  it.runIf(windows)('passes a batch file its arguments quoted, so & runs nothing, and refuses % and "', async () => {
    const result = await run('echo.cmd', '@echo off\r\necho [%1] [%2] %DEMO_KEY%\r\n', ['a b', 'c&d']);
    expect(result).toMatchObject({ ok: true, code: 0, summary: '["a b"] ["c&d"] demo' });
    const refused = await run('echo.cmd', '@echo off\r\necho %1\r\n', ['50%']);
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("can't contain") });
  });

  it.runIf(windows)('runs PowerShell with its arguments', async () => {
    const result = await run('args.ps1', "Write-Output (\"args: \" + ($args -join '|') + \" key: \" + $env:DEMO_KEY)\n", ['a b', 'c']);
    expect(result).toMatchObject({ ok: true, summary: 'args: a b|c key: demo' });
  });

  it.runIf(python)('runs Python with UTF-8 output and reports a failure with its last error line', async () => {
    const result = await run('hello.py', "import sys\nprint('caf\\u00e9 ' + ' '.join(sys.argv[1:]))\n", ['x y']);
    expect(result).toMatchObject({ ok: true, summary: 'café x y' });
    const failed = await run('fail.py', "import sys\nprint('half done')\nsys.exit('no input file')\n", []);
    expect(failed).toMatchObject({ ok: false, code: 1, summary: 'half done', error: 'no input file' });
    expect(failed.log).toContain('no input file');
  });
});

it('puts bin/ alone on PATH when nothing is inherited', () => {
  const folder = join('C:', 'pipes', 'demo');
  expect(binPath(folder, {})).toBe(join(folder, 'bin'));
});

it('writes no key value to the log while the script runs, nor sends it on, also when it comes in two pieces', async () => {
  const [value, first, second] = ['sk-fake-0123456789', 'sk-fake-01', '23456789'];
  writeFileSync(
    join(folder, 'scripts', 'print.mjs'),
    `process.stdout.write('key ${first}');
     setTimeout(() => process.stdout.write('${second} caf\u00e9'), 200);
     setTimeout(() => process.stderr.write('${value}'), 400);
     setTimeout(() => {}, 600);`,
  );
  const logFile = join(folder, '..', 'print.log');
  const seen: string[] = [];
  const watch = setInterval(() => existsSync(logFile) && seen.push(readFileSync(logFile, 'utf8')), 10);
  let sent = '';
  const result = await runScript({
    folder,
    file: actionFile(folder, 'scripts/print.mjs'),
    args: [],
    env: scriptEnv({ folder, keys: {}, hasBin: false }),
    logFile,
    signal: new AbortController().signal,
    secrets: () => [{ value, label: '[CRM]' }],
    onOutput: (text) => (sent += text),
  });
  clearInterval(watch);
  // What was printed so far was there while it ran, without the start of the key.
  expect(seen).toContain('key ');
  expect(seen.filter((log) => log.includes(second))).toEqual([]);
  expect(readFileSync(logFile, 'utf8')).toBe('key [CRM] café[CRM]');
  expect(sent).toBe('key [CRM] café');
  expect(result).toMatchObject({ summary: 'key [CRM] café', stdout: `key ${value} café` });
});
