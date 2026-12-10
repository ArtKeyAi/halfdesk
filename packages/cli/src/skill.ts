import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assets } from './assets';
import { SKILL_NAME } from './names';
import { CliError, EXIT } from './output';

/**
 * The "halfdesk-suite" skill in a project: `SKILL.md` in `.claude/skills/` (Claude Code, OpenCode) and
 * `.agents/skills/` (Codex, OpenCode, Antigravity), with `references/`: copies of this CLI's docs, taken now.
 */

export const SKILL_ROOTS = ['.claude/skills', '.agents/skills'];
/** The docs a skill carries, by their file in `dist/docs`. A missing one is left out. */
const REFERENCES = ['reference.md', 'services.md', 'authoring.md', 'cli.md', 'dev-log.md'];

/** Writes (or replaces) the skill under `root`; returns the files written, relative to it. */
export function writeSkill(root: string, docs = assets.docs): string[] {
  const source = join(assets.skill, 'SKILL.md');
  if (!existsSync(source)) {
    throw new CliError(EXIT.environment, "This copy of the CLI has no skill to write (dist/skill/SKILL.md is missing).", 'Reinstall the CLI (npm install), or build it again from the repo (pnpm --filter @halfdesk/cli build).');
  }
  const skill = readFileSync(source);
  const written: string[] = [];
  for (const base of SKILL_ROOTS) {
    const relative = `${base}/${SKILL_NAME}`;
    const dir = join(root, ...relative.split('/'));
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, 'references'), { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), skill);
    written.push(`${relative}/SKILL.md`);
    for (const file of REFERENCES) {
      if (!existsSync(join(docs, file))) continue;
      copyFileSync(join(docs, file), join(dir, 'references', file));
      written.push(`${relative}/references/${file}`);
    }
  }
  return written;
}
