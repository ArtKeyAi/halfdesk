import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CopyError, copySource, DsuiteError, findRepoRoot, readDsuite, scrubSecrets, type CopyReport } from '@halfdesk/importer';
import type { ImportSource } from '@halfdesk/types';
import { cloneGithub, parseGithubUrl } from './github';
import type { Origin } from './outside';
import { typedPath } from '../paths';
import { removeTree } from '../remove-tree';

/**
 * Getting a source into the import's safe copy. Every way in ends in `copySource`, so one filter decides what is
 * copied, with the `.gitignore` rules from the repo root down. A clone lives only until its copy is made, unless the
 * caller keeps it to look for outside files (then the caller removes it).
 */

/** The official MCP Registry (as `env/registry.ts` searches it). */
const REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0/servers';

export interface FetchDeps {
  dataDir: string;
  /** `https://github.com`; tests point it at local repos. */
  githubBase?: string;
  fetchImpl?: typeof fetch;
}

export interface Fetched {
  copy: CopyReport;
  /** The safe copy's folder. */
  dir: string;
  /** The commit a GitHub source was read at. */
  ref: string | null;
  /** A name for sources whose files don't name themselves: the folder, repo or file. */
  name: string;
  /** Where the files are on disk, for outside files and project values; null for a file, a zip or pasted config. */
  origin: Origin | null;
  /** M6d: the source was a `.dsuite` file, every hash checked: it must hold a suite, and needs no import agent. */
  dsuite: boolean;
}

/** A short label for the source, as the review and the source record show it. Never the pasted text. */
export function sourceLabel(source: ImportSource): string {
  switch (source.type) {
    case 'folder':
    case 'file':
      return source.path;
    case 'github':
      return source.url;
    case 'mcpRegistry':
      return source.name;
    case 'mcpConfig':
      return 'Pasted MCP server config';
  }
}

/**
 * What's wrong with a folder or file source on this computer, in words, or null. Checked before an import starts (so a
 * mistyped path makes no import) and again when it fetches (an update or a retry, after the path may have gone).
 */
export function localSourceProblem(source: ImportSource): string | null {
  if (source.type !== 'folder' && source.type !== 'file') return null;
  const path = typedPath(source.path);
  let isFolder: boolean;
  try {
    isFolder = statSync(path).isDirectory();
  } catch {
    return `There's no ${source.type} at ${path}.`;
  }
  if (source.type === 'folder' && !isFolder) return `${path} is a file, not a folder.`;
  if (source.type === 'file' && isFolder) return `${path} is a folder, not a file.`;
  return null;
}

/** Pasted text with its literal secrets replaced, so the raw text is never stored or shown. */
export function scrubbedSource(source: ImportSource): ImportSource {
  if (source.type !== 'mcpConfig') return source;
  const kind = /modelcontextprotocol\.io\/schemas|"packages"|"remotes"/.test(source.text) ? 'server.json' : '.mcp.json';
  return { type: 'mcpConfig', text: scrubSecrets(source.text, kind).text };
}

export async function fetchSource(
  deps: FetchDeps,
  source: ImportSource,
  folders: { copy: string; clone: string },
  say: (line: string) => void,
  signal?: AbortSignal,
  /** Keep a GitHub folder's clone (the caller removes it) so its outside files can be found. */
  keepClone = false,
): Promise<Fetched> {
  const done = (copy: CopyReport, ref: string | null, name: string, origin: Origin | null = null, dsuite = false): Fetched => {
    if (copy.suiteDir) say(`It keeps its suite in ${copy.suiteDir}/, so only that folder is imported.`);
    say(`Copied ${count(copy.files, 'file')} into a safe copy.${copy.skipped.length > 0 ? ` Left out ${copy.skipped.length}.` : ''}`);
    if (copy.secretsRemoved.length > 0) say(`Replaced ${count(copy.secretsRemoved.length, 'secret')} with a key reference.`);
    return { copy, dir: folders.copy, ref, name, origin, dsuite };
  };
  const problem = localSourceProblem(source);
  if (problem) throw new Error(problem);
  switch (source.type) {
    case 'folder': {
      const path = typedPath(source.path);
      say('Copying the folder into a safe copy.');
      const repoRoot = findRepoRoot(path, homedir());
      const copy = await copySource({ type: 'folder', path }, folders.copy, undefined, { gitignoreRoot: repoRoot ?? path });
      return done(copy, null, basename(path), { dir: copiedFrom(path, copy), repoRoot, sparse: false });
    }
    case 'file': {
      const path = typedPath(source.path);
      if (/\.dsuite$/i.test(path)) return fetchDsuite(path, folders, say, done);
      say('Copying the file into a safe copy.');
      return done(await copySource({ type: 'file', path }, folders.copy), null, fileName(path));
    }
    case 'mcpConfig':
      return done(await copySource({ type: 'text', text: source.text }, folders.copy), null, 'mcp-server');
    case 'mcpRegistry': {
      say(`Reading ${source.name} from the MCP Registry.`);
      const text = await registryServer(source.name, deps.fetchImpl ?? fetch, signal);
      return done(await copySource({ type: 'text', text }, folders.copy), null, source.name.split('/').pop() ?? source.name);
    }
    case 'github': {
      const target = parseGithubUrl(source.url);
      say(`Cloning github.com/${target.owner}/${target.repo}${target.ref ? ` at ${target.ref}` : ''}.`);
      let kept = false;
      try {
        const ref = await cloneGithub({ dataDir: deps.dataDir, target, dest: folders.clone, base: deps.githubBase, signal });
        say(`Read commit ${ref.slice(0, 12)}.`);
        const inside = target.path ? join(folders.clone, ...target.path.split('/')) : folders.clone;
        if (!existsSync(inside)) throw new Error(`There is no ${target.path} in ${target.owner}/${target.repo}.`);
        const isFile = statSync(inside).isFile();
        if (target.blob !== isFile) throw new Error(`${target.path} is ${isFile ? 'a file' : 'a folder'} in ${target.owner}/${target.repo}.`);
        // A repo's tests and CI never run in a suite: left out before the 5,000-file cap counts.
        const copy = await copySource({ type: isFile ? 'file' : 'folder', path: inside }, folders.copy, undefined, isFile ? {} : { gitignoreRoot: folders.clone, withoutTests: true }).catch(
          (error: unknown) => {
            if (!(error instanceof CopyError) || error.limit !== 'files') throw error;
            const repo = `github.com/${target.owner}/${target.repo}`;
            throw new Error(`${repo} has more than 5,000 files besides its tests. Import one of its folders instead, with a ${repo}/tree/<branch>/<folder> link.`);
          },
        );
        kept = keepClone && !isFile;
        // `cloneGithub` makes a partial clone for a URL with a path (never for a local test repo).
        const sparse = target.path !== null && !(deps.githubBase ?? '').startsWith('file:');
        return done(copy, ref, target.path ? fileName(inside) : target.repo, kept ? { dir: copiedFrom(inside, copy), repoRoot: folders.clone, sparse } : null);
      } finally {
        if (!kept) removeTree(folders.clone);
      }
    }
  }
}

/**
 * A `.dsuite` file (M6d): unpacked into the clone folder only once every hash matches and no file is extra or missing,
 * then through the same safe copy as any folder (no `.gitignore`; `.halfdesk/context` passes). Its name is the suite's.
 */
async function fetchDsuite(
  path: string,
  folders: { copy: string; clone: string },
  say: (line: string) => void,
  done: (copy: CopyReport, ref: null, name: string, origin: null, dsuite: true) => Fetched,
): Promise<Fetched> {
  say('Checking the .dsuite file.');
  removeTree(folders.clone);
  try {
    const manifest = await readDsuite(path, folders.clone).catch((error: unknown) => {
      if (!(error instanceof DsuiteError)) throw error;
      throw new Error(error.damaged ? error.message : `This .dsuite file can't be imported: ${error.message}`);
    });
    say(`Every file matches its hash (${count(Object.keys(manifest.files).length, 'file')}${manifest.includeData ? ', with its data' : ''}).`);
    const copy = await copySource({ type: 'folder', path: folders.clone }, folders.copy, undefined, { dsuite: true });
    return done(copy, null, manifest.name, null, true);
  } finally {
    removeTree(folders.clone);
  }
}

/** The folder a copy was made from: the source's own, or the `suite/` a project keeps its suite in. */
const copiedFrom = (folder: string, copy: CopyReport) => (copy.suiteDir ? join(folder, copy.suiteDir) : folder);

/** A server's `server.json` from the official registry, by its exact name, at its latest version. */
async function registryServer(name: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<string> {
  const url = new URL(REGISTRY_URL);
  url.searchParams.set('search', name);
  url.searchParams.set('version', 'latest');
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(`Couldn't reach the MCP Registry: ${(error as Error).message}`);
  }
  if (!response.ok) throw new Error(`The MCP Registry answered with HTTP ${response.status}.`);
  const page = (await response.json()) as { servers?: Array<{ server?: { name?: unknown } }> };
  const found = page.servers?.find((item) => item.server?.name === name)?.server;
  if (!found) throw new Error(`The MCP Registry has no server named ${name}.`);
  return JSON.stringify(found, null, 2);
}

function fileName(path: string): string {
  const name = basename(path);
  if (name.toLowerCase() === 'skill.md') return basename(dirname(path));
  return name.replace(/\.[^.]+$/, '') || name;
}

const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
