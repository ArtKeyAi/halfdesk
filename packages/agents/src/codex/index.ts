import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGENT_NAMES } from '@halfdesk/types';
import type { AdapterContext, AgentAdapter, Detection, Inspection } from '../adapter';
import { findOnPath, runCommand } from '../process';
import { invokeScript } from '../terminal';
import { SIGNED_IN_WITH_KEY, authFromAccount, defaultTiers, toModelInfo, usageFromRateLimits } from './account';
import { codexEnv, launchArgs, resolveCodex, type Profile } from './launch';
import { AccountReply, ModelListReply, RateLimitsReply } from './protocol';
import { openServer, quietHandlers } from './server';
import { startCodexSession } from './session';

const notInstalled: Detection = { installed: false, path: null, version: null, source: null };

/**
 * Codex, driven over `codex app-server` on the user's own install. With an OpenAI key linked in the app, it runs
 * in a private Codex home on that key; otherwise on the user's own home and ChatGPT sign-in.
 */
export function createCodexAdapter(context: AdapterContext): AgentAdapter {
  async function profile(): Promise<Profile> {
    const apiKey = (await context.providerKeys())['openai'] ?? null;
    if (!apiKey) return { home: null, apiKey: null };
    const home = join(context.dataDir, 'codex');
    await mkdir(home, { recursive: true });
    return { home, apiKey };
  }

  return {
    id: 'codex',
    name: AGENT_NAMES.codex,

    async detect() {
      // The standalone installers' default folders, for an install made after the app started (PATH not refreshed yet).
      const standalone =
        process.platform === 'win32'
          ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')
          : join(homedir(), '.local', 'bin', 'codex');
      const file = resolveCodex([...findOnPath('codex'), standalone].filter((candidate) => existsSync(candidate)));
      if (!file) return notInstalled;
      const result = await runCommand(file, ['--version'], { env: codexEnv(file, { home: null, apiKey: null }) });
      const version = /\d+\.\d+\.\d+/.exec(result.stdout)?.[0] ?? null;
      return { installed: true, path: file, version, source: 'user' };
    },

    async inspect(detection): Promise<Inspection> {
      if (!detection.path) throw new Error('Codex isn\'t installed.');
      const launch = await profile();
      await mkdir(context.dataDir, { recursive: true });
      // One short process with no thread and no prompt.
      const server = await openServer(
        detection.path,
        { cwd: context.dataDir, env: codexEnv(detection.path, launch), args: launchArgs(launch, process.platform) },
        quietHandlers,
      );
      try {
        const listed = ModelListReply.parse(await server.rpc.request('model/list', { includeHidden: false, limit: 100 }));
        if (launch.apiKey) return { auth: SIGNED_IN_WITH_KEY, providers: [], usage: null, models: toModelInfo(listed.data, 'key') };
        const auth = authFromAccount(AccountReply.parse(await server.rpc.request('account/read', { refreshToken: false })));
        const models = toModelInfo(listed.data, auth.method === 'chatgpt' ? 'plan' : auth.method === 'api key' ? 'key' : undefined);
        const usage =
          auth.method === 'chatgpt'
            ? await server.rpc.request('account/rateLimits/read', {}).then(
                (reply) => usageFromRateLimits(RateLimitsReply.parse(reply).rateLimits, Date.now()),
                () => null,
              )
            : null;
        return { auth, providers: [], usage, models };
      } finally {
        await server.close();
      }
    },

    // M6: `account/rateLimits/read` alone (about 1.2 s). On an API key there are no plan windows, so nothing starts.
    async readUsage(detection) {
      if (!detection.path) return null;
      const launch = await profile();
      if (launch.apiKey) return null;
      await mkdir(context.dataDir, { recursive: true });
      const server = await openServer(
        detection.path,
        { cwd: context.dataDir, env: codexEnv(detection.path, launch), args: launchArgs(launch, process.platform) },
        quietHandlers,
      ).catch(() => null);
      if (!server) return null;
      try {
        const reply = RateLimitsReply.safeParse(await server.rpc.request('account/rateLimits/read', {}).catch(() => null));
        return reply.success ? usageFromRateLimits(reply.data.rateLimits, Date.now()) : null;
      } finally {
        await server.close();
      }
    },

    defaultTiers,

    installScript(platform) {
      return platform === 'win32'
        ? 'irm https://chatgpt.com/codex/install.ps1 | iex'
        : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh';
    },

    signInScript(detection, platform) {
      return invokeScript(detection.path ?? 'codex', ['login'], platform);
    },

    async start(detection, options) {
      if (!detection.path) throw new Error('Codex isn\'t installed.');
      return startCodexSession(detection.path, options, await profile());
    },

    takesImages: true,
  };
}
