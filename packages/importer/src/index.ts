/**
 * The importer (M4): turns a source (a plugin, a marketplace, a skill, an MCP server, a Goose recipe, an Archon
 * workflow, an agent project, a Halfdesk suite) into a suite folder in the M3 format. Plain functions over
 * files: no agents, no network, no git. The orchestrator fetches and clones, runs the import agent and keeps state.
 * Notes: `docs/milestones/m4/importer.md`.
 *
 * An import, in order:
 * 1. `copySource(input, <data>/imports/<id>/src, limits, { gitignoreRoot })` → `CopyReport`: the filtered copy
 *    (secrets, keys, symlinks and `.gitignore`d paths out). `findRepoRoot(folder, home)` gives the root.
 *    A project that keeps its suite in `suite/` (`halfdesk new`) gives that folder alone (`report.suiteDir`).
 * 2. `detectSource(copy, report.entry, report.suiteDir)` → `Detection`, or why it isn't a workflow.
 *    - Marketplace: `readMarketplace(copy)` → choices; `resolveChoice(market, name)` → a folder in the copy, a repo to
 *      clone (then copy its `subdir` through `copySource` and detect that), or a refusal. Read the plugin with
 *      `readSource(pluginRoot, detection, { market: { kind, entry } })`.
 *    - Several Archon workflows: `archonChoices(copy)`; read the chosen one with `{ ...detection, entry: choice.where }`.
 * 3. `readSource(root, detection, { name, copy: report })` → `SourceSummary` with a baseline draft. Then
 *    `findOutside({ summary, sourceDir, repoRoot, homeDir })` → files outside the folder the texts use; copy them with
 *    `copySource({ type: 'paths', items }, outsideDir, …)` and read again with `{ …, outside: { dir, files } }`.
 *    `projectMcpEntries(text, file, names)` reads the needed entries of a project `.mcp.json` above the folder
 *    (names only); `projectMcpValues` and `mcpEntry` also give the values, for the user's click that stores them.
 * 4. A Halfdesk suite skips the agent: use `summary.baseline` as the draft. Otherwise the import agent gets
 *    `importPrompt(root, summary, { copy })` and three bridge tools: `listSource`, `readSourceFile` and import_submit,
 *    whose input is checked with `checkDraft` (schema: `draftJsonSchema()`); its problems go back to the agent.
 * 5. `finishImport({ summary, draft, copy, source: root, stage, include?, sharedServers?, sourceMcp? })` → checks,
 *    builds (`buildSuite`, which ends with `loadSuite`) and returns the `ImportReview`.
 * 6. Update from source: `fileHashes` of the last import, the folder and the new build, then
 *    `planMerge(base, ours, theirs, isGenerated)` and `mergeSummary(plan, conflicted)` for the review's `merge`.
 *
 * M6d `.dsuite` files: `packDsuite(folder, suite, …)` makes one; `readDsuite(file, dest)` checks every hash and unpacks
 * it, then `copySource({ type: 'folder', path: dest }, …, { dsuite: true })` is step 1 and the rest runs as for a
 * Halfdesk suite (no agent).
 */

export { ignoredOnDisk } from './gitignore';
export { copySource, skipReason, safeBytes, CopyError, COPY_LIMITS, type CopyInput, type CopyLimits, type CopyOptions, type CopyReport } from './copy';
export { dsuiteFiles, packDsuite, readDsuite, DsuiteError, DSUITE_MANIFEST } from './dsuite';
export { imageType } from './image';
export { scrubSecrets, type SecretHit } from './secrets';
export { packageFacts, PackageFactsError, type PackageFacts } from './market-facts';
export * from './sign';
export { detectSource, type Detection, type DetectResult } from './detect';
export { readMarketplace, resolveChoice, archonChoices, type Marketplace, type ResolvedChoice } from './marketplace';
export { readSource, type ReadOptions } from './read';
export { findOutside, findRepoRoot } from './read/outside';
export { draftFromSuite } from './read/suite';
export { REGENERATED, REPLACED, NOT_IMPORTED } from './read/keep';
export { mcpEntry, projectMcpEntries, projectMcpValues, type McpEntryValues, type SourceMcpEntry } from './mcp-entries';
export { keyName } from './names';
export { pathMap, rewritePaths, type PathMap } from './paths';
export { Draft, DraftAgent, checkDraft, draftJsonSchema, toManifest, type DraftCheck } from './draft';
export { importPrompt, listSource, readSourceFile, type PromptOptions, type SourceRead } from './prompt';
export { buildSuite, launchProblems, regenerateNativeFiles, setSuiteName, SWITCHED_OFF, type BuildInput, type BuildResult } from './build';
export { buildReview, keptPath, type ReviewInput } from './review';
export { finishImport, type FinishResult } from './finish';
export { planMerge, mergeSummary, type FileMap, type MergeAction, type MergeStep } from './merge';
export { fileHashes, treeHash, listFiles, parseJson } from './files';
export type * from './summary';

/**
 * The importer's format version, kept in an import's source record: an update whose source is unchanged still
 * re-imports when the version moved. 2: whole folders, outside files, path rewrites and MCP needs (import gaps).
 * 3 (M6d): actions, bundles and outputs proposed, MCP needs named in prose, outside wording rewritten.
 * 4: a draft's required files and action scripts named by their source path point to where the suite keeps them.
 */
export const IMPORTER_VERSION = 4;
