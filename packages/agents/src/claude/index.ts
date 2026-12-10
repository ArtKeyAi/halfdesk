import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGENT_NAMES } from '@halfdesk/types';
import type { AdapterContext, AgentAdapter, Detection, Inspection } from '../adapter';
import { findOnPath, needsShell, runCommand } from '../process';
import { invokeScript } from '../terminal';
import { claudeBilling, defaultTiers, parseAuthStatus, toModelInfo, usageFromGetUsage } from './account';
import { claudeEnv } from './launch';
import { startClaudeSession } from './session';

const notInstalled: Detection = { installed: false, path: null, version: null, source: null };

/** The real `claude` binary: the first non-shim on PATH, or the native installer's location. */
function findClaude(): string | null {
  const native = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return [...findOnPath('claude'), native].find((file) => !needsShell(file) && existsSync(file)) ?? null;
}

/** Claude Code, driven over stream-json on the user's own install and sign-in. */
export function createClaudeAdapter(context: AdapterContext): AgentAdapter {
  return {
    id: 'claude',
    name: AGENT_NAMES.claude,

    async detect() {
      const file = findClaude();
      if (!file) return notInstalled;
      const result = await runCommand(file, ['--version'], { env: claudeEnv() });
      const version = /\d+\.\d+\.\d+/.exec(result.stdout)?.[0] ?? null;
      return { installed: true, path: file, version, source: 'user' };
    },

    async inspect(detection): Promise<Inspection> {
      if (!detection.path) throw new Error('Claude Code isn\'t installed.');
      const status = await runCommand(detection.path, ['auth', 'status'], { env: claudeEnv() });
      const auth = parseAuthStatus(status.stdout, status.code);

      // One short process with no prompt: `initialize` lists the models, `get_usage` reads the plan windows.
      const cwd = join(context.dataDir, 'claude-probe');
      await mkdir(cwd, { recursive: true });
      const session = await startClaudeSession(detection.path, { cwd, mode: 'manual', model: null });
      try {
        const usage =
          auth.state === 'signedIn'
            ? await session.control({ subtype: 'get_usage' }).then(
                (reply) => usageFromGetUsage(reply, Date.now()),
                () => null,
              )
            : null;
        return { auth, providers: [], usage, models: toModelInfo(session.models, claudeBilling(auth)) };
      } finally {
        await session.close();
      }
    },

    // M6: one short process with no prompt and no `auth status` (about 4 s). A signed-out CLI, an error or a timeout is null.
    async readUsage(detection) {
      if (!detection.path) return null;
      const cwd = join(context.dataDir, 'claude-probe');
      await mkdir(cwd, { recursive: true });
      const session = await startClaudeSession(detection.path, { cwd, mode: 'manual', model: null, persist: false }).catch(() => null);
      if (!session) return null;
      try {
        const reply = await session.control({ subtype: 'get_usage' }).catch(() => null);
        return reply ? usageFromGetUsage(reply, Date.now()) : null;
      } finally {
        await session.close();
      }
    },

    defaultTiers,

    installScript(platform) {
      return platform === 'win32'
        ? 'irm https://claude.ai/install.ps1 | iex'
        : 'curl -fsSL https://claude.ai/install.sh | bash';
    },

    signInScript(detection, platform) {
      return invokeScript(detection.path ?? 'claude', ['auth', 'login'], platform);
    },

    start(detection, options) {
      if (!detection.path) return Promise.reject(new Error('Claude Code isn\'t installed.'));
      return startClaudeSession(detection.path, options);
    },

    takesImages: true,
  };
}
