import { writeFileSync } from 'node:fs';
import { basename, delimiter, extname, join } from 'node:path';
import type { ScriptCommand } from './script';

/**
 * Arguments too long for the command line. The system limits a program's arguments (on Windows about 32,000 characters
 * in all, elsewhere 128 KB each), so a longer call puts them in a file and starts the script through a small launcher
 * that puts them back: the script finds them where it always does (`process.argv`, `sys.argv`, `param()` and `$args`,
 * `$1`), whole and unchanged, and stays its own main module. What the script starts itself inherits none of it.
 */

/** The most text one action's arguments hold together, in bytes. */
export const ARGS_LIMIT = 5_000_000;

/** `cmd` reads at most this many characters. */
const CMD_LIMIT = 8_191;
/** Windows starts a program with at most 32,767; uv, py and Git's bash start another one with a longer line. */
const WINDOWS_LIMIT = 30_000;
/** Linux allows 128 KB an argument; macOS 1 MB for the arguments and the environment together. */
const ARG_LIMIT = 120_000;
const TOTAL_LIMIT = 500_000;

const BATCH = new Set(['.cmd', '.bat']);
/** The scripts a launcher exists for; anything else is started as a program. */
const LAUNCHED = new Set(['.py', '.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.ps1', '.sh']);

/** A Windows command line's length at most: each argument quoted, every quote and backslash in it escaped. */
const quotedLength = (args: readonly string[]) => args.reduce((sum, arg) => sum + arg.length + (arg.match(/["\\]/g)?.length ?? 0) + 3, 0);

/** Whether the command line is longer than the system starts a program with. */
export function tooLong(args: readonly string[]): boolean {
  if (process.platform === 'win32') return quotedLength(args) > WINDOWS_LIMIT;
  const sizes = args.map((arg) => Buffer.byteLength(arg));
  return sizes.some((size) => size > ARG_LIMIT) || sizes.reduce((sum, size) => sum + size, 0) > TOTAL_LIMIT;
}

/** Why a script can't take these arguments at all, in one sentence; null when it can. */
export function argsProblem(file: string, args: readonly string[]): string | null {
  if (args.some((arg) => arg.includes('\0'))) return "The inputs have a null character in them, which a script can't take.";
  if (args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0) > ARGS_LIMIT) return `The inputs are too long: an action takes at most ${ARGS_LIMIT / 1_000_000} MB of text.`;
  const ext = extname(file).toLowerCase();
  if (BATCH.has(ext)) {
    return quotedLength([file, ...args]) > CMD_LIMIT ? `The inputs are too long for ${basename(file)}: Windows gives a batch file at most about 8,000 characters.` : null;
  }
  if (LAUNCHED.has(ext) || !tooLong([file, ...args])) return null;
  return `The inputs are too long for ${basename(file)}: the system gives a program at most about ${process.platform === 'win32' ? '30,000 characters' : '120 KB'}.`;
}

/**
 * Every launcher checks that it runs the call it was made for (the file's path as the only argument), so a process the
 * script starts, which may inherit it, keeps its own arguments.
 */
const NODE = `const { isMainThread } = require('node:worker_threads');
const source = require('node:path').join(__dirname, 'args');
if (isMainThread && process.argv.length === 3 && process.argv[2] === source) {
  process.argv.splice(2, 1, ...require('node:fs').readFileSync(source, 'utf8').split('\\0').slice(0, -1));
  const at = process.execArgv.indexOf(__filename);
  if (at > 0) process.execArgv.splice(at - 1, 2);
}
`;

/** Runs the script as `__main__` itself, with only the names a script starts with. */
const PYTHON = `import sys
def _halfdesk():
    import os
    from importlib.machinery import SourceFileLoader
    path, source = sys.argv[1:3]
    with open(source, 'rb') as file:
        sys.argv[:] = [path] + file.read().decode('utf-8').split('\\0')[:-1]
    if not getattr(sys.flags, 'safe_path', False):
        sys.path[0] = os.path.dirname(path)
    main = sys.modules['__main__'].__dict__
    for name in ('sys', '_halfdesk'):
        del main[name]
    main.update(__file__=path, __cached__=None, __loader__=SourceFileLoader('__main__', path))
    with open(path, 'rb') as file:
        code = compile(file.read(), path, 'exec', dont_inherit=True)
    exec(code, main)
_halfdesk()
`;

/**
 * uv reads the script it's given (its inline metadata), so that stays the script, and Python finds the arguments as it
 * starts: it imports `sitecustomize` from PYTHONPATH. The one this stands in front of, if any, still runs.
 */
const PYTHON_SITE = `def _halfdesk():
    import os, sys
    here = os.path.dirname(os.path.abspath(__file__))
    source = os.path.join(here, 'args')
    sys.path[:] = [path for path in sys.path if not path or os.path.abspath(path) != here]
    if sys.argv[1:] == [source]:
        with open(source, 'rb') as file:
            sys.argv[1:] = file.read().decode('utf-8').split('\\0')[:-1]
        before = os.environ.pop('HALFDESK_PYTHONPATH', '')
        if before:
            os.environ['PYTHONPATH'] = before
        else:
            os.environ.pop('PYTHONPATH', None)
    mine = sys.modules.pop('sitecustomize', None)
    try:
        import sitecustomize
    except ImportError as error:
        if error.name != 'sitecustomize':
            raise
    finally:
        sys.modules.setdefault('sitecustomize', mine)
_halfdesk()
`;

/**
 * The arguments as `powershell -File` reads them: `-Name` names a parameter, and so does `-Name:value`. Splatting
 * takes a name from the note property PowerShell itself leaves on the ones in `$args`.
 */
const POWERSHELL = `param($HalfdeskScript, $HalfdeskSource)
$HalfdeskItems = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($HalfdeskSource)).Split([char]0)
$HalfdeskArgs = @()
$HalfdeskSwitches = @{}
for ($HalfdeskAt = 0; $HalfdeskAt -lt $HalfdeskItems.Length - 1; $HalfdeskAt++) {
  $HalfdeskItem = $HalfdeskItems[$HalfdeskAt]
  if ($HalfdeskItem -match '\\A(-[A-Za-z_?][\\w-]*)(:([\\s\\S]*))?\\z') {
    $HalfdeskName = $Matches[1]
    $HalfdeskValue = $Matches[3]
    if ($HalfdeskValue -eq '$true' -or $HalfdeskValue -eq '$false') {
      $HalfdeskSwitches[$HalfdeskName.Substring(1)] = $HalfdeskValue -eq '$true'
      continue
    }
    $HalfdeskText = New-Object psobject $HalfdeskName
    $HalfdeskText.psobject.Properties.Add((New-Object Management.Automation.PSNoteProperty '<CommandParameterName>', $HalfdeskName.Substring(1)))
    $HalfdeskArgs += $HalfdeskText
    if ($HalfdeskValue) { $HalfdeskArgs += $HalfdeskValue }
  } else {
    $HalfdeskArgs += $HalfdeskItem
  }
}
& $HalfdeskScript @HalfdeskSwitches @HalfdeskArgs
if (-not $?) { exit $LASTEXITCODE }
`;

/** For `bash -c`, whose `$0` is the script and `$1` the file. bash 3.2 (macOS) has no `mapfile -d`. */
const BASH = `halfdesk_args=(); while IFS= read -r -d '' halfdesk_arg; do halfdesk_args+=("$halfdesk_arg"); done < "$1"; set -- "\${halfdesk_args[@]}"; unset halfdesk_args halfdesk_arg; source "$0"`;

/**
 * How to start a script with its arguments in a file, from the command that starts it with none (`scriptCommand`) in
 * the environment `env`. `dir` is a folder of its own, for the launcher and the file; delete it once the script ends.
 */
export function withArgsFile(bare: ScriptCommand, file: string, args: readonly string[], env: Record<string, string>, dir: string): ScriptCommand {
  const save = (name: string, text: string) => {
    const path = join(dir, name);
    writeFileSync(path, text, { encoding: 'utf8', mode: 0o600 });
    return path;
  };
  // Each argument ends with a null character, which none can hold.
  const source = save('args', args.map((arg) => `${arg}\0`).join(''));
  const before = bare.args.slice(0, -1);
  switch (extname(file).toLowerCase()) {
    case '.py': {
      if (before.length === 0) return { ...bare, args: [save('launch.py', PYTHON), file, source] };
      save('sitecustomize.py', PYTHON_SITE);
      const own = env['PYTHONPATH'];
      return {
        ...bare,
        args: [...before, file, source],
        env: { ...bare.env, PYTHONPATH: own ? `${dir}${delimiter}${own}` : dir, ...(own ? { HALFDESK_PYTHONPATH: own } : {}) },
      };
    }
    case '.ps1':
      return { ...bare, args: [...before, save('launch.ps1', POWERSHELL), file, source] };
    case '.sh':
      return { ...bare, args: ['-c', BASH, file, source] };
    default:
      return { ...bare, args: ['--require', save('launch.cjs', NODE), file, source] };
  }
}
