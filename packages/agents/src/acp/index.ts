import { mkdir } from 'node:fs/promises';
import { AGENT_NAMES, type ModelInfo } from '@halfdesk/types';
import type { AdapterContext, AgentAdapter, Detection, Inspection } from '../adapter';
import { runCommand, type CommandResult } from '../process';
import { invokeScript } from '../terminal';
import { agyDirs, agyPrintEnv, antigravityAgent, antigravityModels, defaultTiers, findAgy, planOf } from './antigravity';
import { toModelInfo } from './models';
import { startAcpSession } from './session';
import { parseUsage, type UsageCheck } from './usage';

const notInstalled: Detection = { installed: false, path: null, version: null, source: null };

/** Antigravity CLI over ACP, on the user's own install and Google sign-in. */
export function createAntigravityAdapter(context: AdapterContext): AgentAdapter {
  const dirs = agyDirs(context.dataDir);
  const agent = antigravityAgent(dirs);

  // The last check's models: `/usage` names each group's models, and `readUsage` has no session to list them.
  let knownModels: ModelInfo[] = [];

  /** A slash command in print mode: it reads usage without a model turn (checked by `num_turns`). */
  async function usageRun(file: string): Promise<CommandResult> {
    await mkdir(dirs.home, { recursive: true });
    return runCommand(file, ['-p', '/usage', '--output-format', 'json'], { cwd: dirs.home, env: agyPrintEnv(dirs), timeoutMs: 45_000 });
  }

  async function usageCheck(file: string): Promise<UsageCheck> {
    return parseUsage(await usageRun(file), Date.now(), knownModels);
  }

  return {
    id: agent.id,
    name: AGENT_NAMES.antigravity,

    async detect() {
      const file = findAgy();
      if (!file) return notInstalled;
      await mkdir(dirs.home, { recursive: true });
      const result = await runCommand(file, ['--version'], { env: agyPrintEnv(dirs) });
      const version = /\d+\.\d+\.\d+/.exec(result.stdout)?.[0] ?? null;
      return { installed: true, path: file, version, source: 'user' };
    },

    async inspect(detection): Promise<Inspection> {
      if (!detection.path) throw new Error('Antigravity isn\'t installed.');
      const result = await usageRun(detection.path);
      const check = parseUsage(result, Date.now(), knownModels);
      if (check.problem) throw new Error(check.problem);
      if (check.auth.state !== 'signedIn') return { auth: check.auth, providers: [], usage: null, models: [] };

      // A session with no prompt lists the models and names the plan.
      await mkdir(dirs.probe, { recursive: true });
      const session = await startAcpSession(detection.path, agent, { cwd: dirs.probe, mode: 'manual', model: null });
      try {
        const models = antigravityModels(toModelInfo(session.reply));
        if (models.length) knownModels = models;
        const usage = parseUsage(result, Date.now(), models).usage;
        return { auth: { ...check.auth, plan: planOf(session.reply) }, providers: [], usage, models };
      } finally {
        await session.close();
      }
    },

    // M6: the `/usage` command alone (about 3.2 s), with no ACP session.
    async readUsage(detection) {
      if (!detection.path) return null;
      const check = await usageCheck(detection.path).catch(() => null);
      return check && !check.problem ? check.usage : null;
    },

    defaultTiers,

    installScript(platform) {
      return platform === 'win32'
        ? 'irm https://antigravity.google/cli/install.ps1 | iex'
        : 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
    },

    signInScript(detection, platform) {
      return invokeScript(detection.path ?? 'agy', ['acp', '--login'], platform);
    },

    start(detection, options) {
      if (!detection.path) return Promise.reject(new Error('Antigravity isn\'t installed.'));
      return startAcpSession(detection.path, agent, options);
    },

    // Sent as images when the agent says at `initialize` that it takes them; otherwise the session names their paths.
    takesImages: true,
  };
}
