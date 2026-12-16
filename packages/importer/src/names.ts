import type { Tier } from '@halfdesk/types';

/** Names the suite format accepts, made from whatever the source called things. */

/** An agent, step or skill name: letters, digits, - and _ (up to 64), as `AgentName` in `packages/suite`. */
export function slug(text: string, fallback = 'agent'): string {
  const base = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .toLowerCase()
    .slice(0, 62)
    .replace(/[-_]+$/, '');
  // Windows reserves these as file names (agents/con.md), with or without an extension.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(base)) return `${base}-1`;
  return base || fallback;
}

/** An environment variable name for a key: `tracker_token` → `TRACKER_TOKEN`. A name already in that form stays as it is. */
export function keyName(text: string): string {
  // `LAST30DAYS_ENGINE` is what the script reads: splitting it at a digit would make a key it never sees.
  if (/^[A-Z][A-Z0-9_]*$/.test(text)) return text.slice(0, 64).replace(/_+$/, '') || 'KEY';
  const name = text
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const safe = /^[A-Z]/.test(name) ? name : `KEY_${name}`;
  return safe.slice(0, 64).replace(/_+$/, '') || 'KEY';
}

/** An input or setup field id: starts with a letter; letters, digits and _. */
export function fieldId(text: string): string {
  const id = text.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return (/^[A-Za-z]/.test(id) ? id : `f_${id}`).slice(0, 64);
}

/** A readable title from an id: `blog_name` → `Blog name`. */
export function titleOf(id: string): string {
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  const text = words.replace(/\b(api|url|id|mcp|aws|ssh|gpu|ai|oauth)\b/g, (word) => (word === 'oauth' ? 'OAuth' : word.toUpperCase()));
  return text ? text[0]!.toUpperCase() + text.slice(1) : id;
}

/** Names steps can't use: the environment the system or the app sets. */
export const RESERVED_ENV = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'SHELL', 'PWD', 'USER', 'USERNAME', 'LANG', 'NODE_OPTIONS', 'NODE_PATH',
]);

/** Variables agents and plugins set themselves: references to them are never keys. */
export const PLUGIN_VARS = new Set([
  'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'PLUGIN_ROOT', 'PLUGIN_DATA', 'CLAUDE_PROJECT_DIR', 'CLAUDE_SKILL_DIR',
  'ARGUMENTS', 'CLAUDE_SESSION_ID',
]);

/**
 * The tier a model name or effort suggests. Claude's aliases and full ids, Archon's tier words, Codex's effort, and
 * common small-model words. Null when nothing matches (`inherit`, an unknown id).
 */
export function tierFromModel(model: string | null | undefined, effort?: string | null): Tier | null {
  const text = (model ?? '').toLowerCase();
  if (/\b(haiku|small|mini|nano|flash|lite)\b|haiku/.test(text)) return 'fast';
  if (/\b(sonnet|medium)\b|sonnet/.test(text)) return 'standard';
  if (/\b(opus|large)\b|opus/.test(text)) return 'strong';
  const level = (effort ?? '').toLowerCase();
  if (level === 'low' || level === 'minimal') return 'fast';
  if (level === 'medium') return 'standard';
  if (level === 'high' || level === 'xhigh') return 'strong';
  return null;
}

/** Claude's model alias for a tier, for the native Claude Code files. */
export const CLAUDE_MODELS: Record<Tier, string> = { fast: 'haiku', standard: 'sonnet', strong: 'opus' };

/** Codex's reasoning effort for a tier. */
export const CODEX_EFFORT: Record<Tier, string> = { fast: 'low', standard: 'medium', strong: 'high' };
