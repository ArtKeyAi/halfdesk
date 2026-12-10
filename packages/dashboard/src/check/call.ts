// Node side only: `@halfdesk/suite` reads files, so this entry needs Node's types (the frame never imports it).
/// <reference types="node" />
import { checkFields, checkInputs, OUTCOMES_COLLECTION, type CollectionSpec } from '@halfdesk/suite';
import { DEFAULT_WORKFLOW, dashboardSdk, type DashboardSdk, type GateKind, type InputField, type InputValues, type ScheduleCreator } from '@halfdesk/types';
import type { z } from 'zod';
import { globProblem, pathProblem } from './paths';

/**
 * `checkCall`: one dashboard SDK call checked against its suite (M5 "The message path", M5b D8–D11). Pure: the
 * orchestrator passes the facts it read, then resolves paths on disk and runs the call. Params are parsed with the
 * SDK's zod schemas (unknown extra fields are dropped, as zod does), then checked against the suite.
 */

/** A gate waiting for a decision, in one of this suite's runs. */
export interface PendingGate {
  runId: string;
  stepId: string;
  kind: GateKind;
}

/** What a call is checked against. Read by the orchestrator for each call. */
export interface CallFacts {
  /** The default workflow's inputs (`inputs:`), for a suite that lists no workflows. */
  inputs: InputField[];
  /** The parameter fields (`parameters:`). */
  parameters: InputField[];
  /** The key names the suite declares (`keys:`). */
  keys: readonly string[];
  /** M11: the services it declares (`services:`), by id. Absent: none. */
  services?: readonly string[];
  /** The hosts the suite declares (`domains:`), such as `api.example.com`, `*.example.com` or `localhost:8080`. */
  domains: readonly string[];
  /** M6d: the declared actions and their inputs: `actions.run` names one of them. */
  actions: ReadonlyArray<{ name: string; inputs: InputField[] }>;
  /** M6d: the declared bundles, by name. */
  bundles: readonly string[];
  /** This suite's run ids. */
  runIds: readonly string[];
  /** M5b: the workflows (`default` first when there is one) and their inputs. */
  workflows: ReadonlyArray<{ id: string; inputs: InputField[] }>;
  /** M5b: the subagents a task may use (`agents/<name>.md`). */
  agents: readonly string[];
  /** M5b: the record collections, with their fields. */
  collections: readonly CollectionSpec[];
  /** M5b: reserved key name to its owner (`action:<name>`, `agent:<name>`). Such a key never reaches a dashboard. */
  reservedKeys: Readonly<Record<string, string>>;
  /** M5b: the declared domains the user has confirmed (pinned): only these get key headers. Lowercase. */
  keyDomains: readonly string[];
  /** M5b: the pending gates of the run a `runs.decide` or `approvals.show` names. */
  pendingGates: readonly PendingGate[];
  /** M6: the outcome fields (`outcomes:`). With any, `collections` holds the reserved `outcomes` collection too. */
  outcomes: readonly InputField[];
  /** M6: this suite's schedules and who made each, read for `schedules.pause` and `schedules.remove`. */
  schedules: ReadonlyArray<{ id: string; createdBy: ScheduleCreator }>;
}

export type SdkMethodName = keyof DashboardSdk & string;
export type CheckedCall =
  | { [M in SdkMethodName]: { ok: true; method: M; params: z.output<DashboardSdk[M]['params']> } }[SdkMethodName]
  | { ok: false; reason: string };

/** What a dashboard reads when it writes the `outcomes` collection directly (M6): only a run's outcome writes it. */
export const RECORD_OUTCOME = 'outcomes are recorded on a run: use recordOutcome.';

const refuse = (reason: string): CheckedCall => ({ ok: false, reason });
const quoted = (text: string) => JSON.stringify(text.slice(0, 64));

export function checkCall(facts: CallFacts, call: { method: string; params: unknown }): CheckedCall {
  if (!Object.hasOwn(dashboardSdk, call.method)) return refuse(`There is no dashboard call "${call.method.slice(0, 100)}".`);
  const method = call.method as SdkMethodName;
  const parsed = dashboardSdk[method].params.safeParse(call.params ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ` : '';
    return refuse(`${method}: ${where}${issue?.message ?? 'invalid params'}`);
  }
  const params = parsed.data as Record<string, unknown>;
  const problem = suiteProblem(facts, method, params);
  return problem ? refuse(`${method}: ${problem}`) : ({ ok: true, method, params } as CheckedCall);
}

/** The checks against the suite. May replace params with checked values (inputs with defaults filled in). */
function suiteProblem(facts: CallFacts, method: SdkMethodName, params: Record<string, unknown>): string | null {
  const runId = params['runId'];
  if (typeof runId === 'string' && !facts.runIds.includes(runId)) return "that run isn't one of this suite's runs.";
  const record = params['record'] as { collection: string } | undefined;
  if (record && !facts.collections.some((collection) => collection.name === record.collection)) {
    return `this suite has no collection ${quoted(record.collection)}.`;
  }

  switch (method) {
    case 'runs.start':
      return startProblem(facts, params);
    case 'schedules.propose': {
      // M6: a proposal names a workflow that exists, or (M6d) a declared action, with inputs that fit it (checked like
      // a run's, or like actions.run's).
      const target = params['target'] as { kind?: 'action' | 'workflow'; name?: string; inputs: InputValues; record: { collection: string } | null };
      if (target.record && !facts.collections.some((collection) => collection.name === target.record!.collection)) {
        return `this suite has no collection ${quoted(target.record.collection)}.`;
      }
      if (target.kind === 'action') {
        const action = facts.actions.find((item) => item.name === target.name);
        if (!action) return `this suite has no action ${quoted(target.name ?? '')}.`;
        const checked = checkInputs(action.inputs, target.inputs);
        if (!checked.ok) return checked.problems.map((problem) => problem.message).join(' ');
        target.inputs = checked.values;
        return null;
      }
      return startProblem(facts, target as unknown as Record<string, unknown>);
    }
    case 'runs.task': {
      const unknown = ((params['agents'] as string[] | undefined) ?? []).filter((agent) => !facts.agents.includes(agent));
      return unknown.length > 0 ? `this suite has no subagent ${[...new Set(unknown)].map(quoted).join(', ')}.` : null;
    }
    case 'actions.run': {
      // M6d: declared actions only, with inputs that fit them.
      const action = facts.actions.find((item) => item.name === params['name']);
      if (!action) return `this suite has no action ${quoted(params['name'] as string)}.`;
      const checked = checkInputs(action.inputs, params['inputs'] as InputValues);
      if (!checked.ok) return checked.problems.map((problem) => problem.message).join(' ');
      params['inputs'] = checked.values;
      return null;
    }
    case 'bundles.list':
    case 'bundles.get':
      return facts.bundles.includes(params['name'] as string) ? null : `this suite has no bundle ${quoted(params['name'] as string)}.`;
    case 'documents.get':
      return pathProblem(params['path'] as string, 'read');
    case 'schedules.pause':
    case 'schedules.remove': {
      // A schedule id carries no suite, so only this check keeps a dashboard to its own suite's schedules.
      const schedule = facts.schedules.find((item) => item.id === params['scheduleId']);
      if (!schedule) return "that schedule isn't one of this suite's.";
      if (method === 'schedules.remove' && schedule.createdBy !== 'dashboard') return 'a dashboard removes only the schedules it proposed. Pause this one instead.';
      return null;
    }
    case 'outcomes.set': {
      if (facts.outcomes.length === 0) return 'this suite records no outcomes. Declare them under outcomes: in suite.yaml.';
      const spec: CollectionSpec = { name: OUTCOMES_COLLECTION, title: 'Outcomes', key: null, fields: facts.outcomes.map((field) => ({ ...field, required: false })) };
      const checked = checkFields(spec, params['values'] as Record<string, unknown>, { creating: false });
      if (!checked.ok) return checked.problems.join(' ');
      params['values'] = checked.fields;
      return null;
    }
    case 'runs.decide':
    case 'approvals.show': {
      // Fail closed: a gate this call can't see (decided already, or never there) isn't decided or shown from here.
      const gate = facts.pendingGates.find((item) => item.runId === runId && item.stepId === params['stepId']);
      // A suite's dashboard may decide any of its gates, money, publish, send and delete included (the user's decision
      // of 2026-11-30, replacing M5b D11 here); the run records the decision as the dashboard's.
      if (!gate) return "that step isn't waiting for approval.";
      return null;
    }
    case 'setup.open': {
      const item = params['item'];
      // M12 `browser`: the checklist's "Connect your browser" (a suite without `browser:` just opens at the next step).
      if (typeof item !== 'string' || item === 'profile' || item === 'browser' || item.startsWith('q:')) return null;
      return item.startsWith('service:') && (facts.services ?? []).includes(item.slice(8)) ? null : `${quoted(item)} isn't something this suite's setup has.`;
    }
    case 'connect.show': {
      const key = params['key'];
      return typeof key === 'string' && !facts.keys.includes(key) ? `${key} isn't a key this suite declares.` : null;
    }
    case 'files.read':
    case 'files.open':
    case 'files.reveal':
      return pathProblem(params['path'] as string, 'read');
    case 'files.write':
    case 'files.delete':
      return pathProblem(params['path'] as string, 'write');
    // An export reads a file of the folder (`from`); where it goes is the user's pick in the Save dialog.
    case 'files.export':
      return typeof params['from'] === 'string' ? pathProblem(params['from'], 'read') : null;
    case 'files.list': {
      const glob = params['glob'];
      return typeof glob === 'string' ? globProblem(glob) : null;
    }
    case 'parameters.save':
      return parameterProblem(facts.parameters, params);
    case 'net.fetch':
      return fetchProblem(facts, params);
    case 'records.list':
    case 'records.get':
    case 'records.history':
      return collectionOf(facts, params) ? null : `this suite has no collection ${quoted(params['collection'] as string)}.`;
    case 'records.delete':
      if (params['collection'] === OUTCOMES_COLLECTION) return RECORD_OUTCOME;
      return collectionOf(facts, params) ? null : `this suite has no collection ${quoted(params['collection'] as string)}.`;
    case 'records.upsert': {
      if (params['collection'] === OUTCOMES_COLLECTION) return RECORD_OUTCOME;
      const spec = collectionOf(facts, params);
      if (!spec) return `this suite has no collection ${quoted(params['collection'] as string)}.`;
      // Types and field names only: whether the row exists (and so which fields it still needs) is the records service's.
      const checked = checkFields(spec, params['fields'] as Record<string, unknown>, { creating: false });
      if (!checked.ok) return checked.problems.join(' ');
      params['fields'] = checked.fields;
      return null;
    }
    default:
      return null;
  }
}

function collectionOf(facts: CallFacts, params: Record<string, unknown>): CollectionSpec | undefined {
  return facts.collections.find((collection) => collection.name === params['collection']);
}

/** A workflow that exists, and inputs that fit it. Without `workflow`, the default one. */
function startProblem(facts: CallFacts, params: Record<string, unknown>): string | null {
  const id = (params['workflow'] as string | undefined) ?? DEFAULT_WORKFLOW;
  const workflow = facts.workflows.find((item) => item.id === id);
  // A suite from before M5b lists no workflows: its top-level inputs are the default's.
  const fields = workflow?.inputs ?? (id === DEFAULT_WORKFLOW && facts.workflows.length === 0 ? facts.inputs : null);
  if (!fields) {
    const known = facts.workflows.map((item) => item.id);
    return `this suite has no workflow ${quoted(id)}${known.length > 0 ? ` (it has ${known.join(', ')})` : ''}.`;
  }
  const checked = checkInputs(fields, params['inputs'] as InputValues);
  if (!checked.ok) return checked.problems.map((problem) => problem.message).join(' ');
  params['inputs'] = checked.values;
  return null;
}

function parameterProblem(fields: InputField[], params: Record<string, unknown>): string | null {
  const given = params['values'] as InputValues;
  const unknown = Object.keys(given).filter((id) => !fields.some((field) => field.id === id));
  if (unknown.length > 0) return `this suite has no parameter ${unknown.map((id) => JSON.stringify(id.slice(0, 64))).join(', ')}.`;
  const values: InputValues = {};
  const problems: string[] = [];
  for (const field of fields) {
    if (!Object.hasOwn(given, field.id)) continue;
    // Each value is checked for its type; a required field may be left out, and keeps its saved value.
    const checked = checkInputs([{ ...field, required: false, default: null }], { [field.id]: given[field.id]! });
    if (checked.ok) Object.assign(values, checked.values);
    else problems.push(...checked.problems.map((problem) => problem.message));
  }
  if (problems.length > 0) return problems.join(' ');
  params['values'] = values;
  return null;
}

const ownerText = (owner: string) => owner.replace(/^action:/, 'the action ').replace(/^agent:/, 'the subagent ');

function fetchProblem({ keys, domains, reservedKeys, keyDomains }: CallFacts, params: Record<string, unknown>): string | null {
  const url = new URL(params['url'] as string);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'only http and https URLs can be fetched.';
  const keyHeaders = (params['keyHeaders'] as Array<{ key: string }> | undefined) ?? [];
  const undeclared = keyHeaders.filter((header) => !keys.includes(header.key)).map((header) => header.key);
  if (undeclared.length > 0) return `${[...new Set(undeclared)].join(', ')} ${undeclared.length === 1 ? "isn't a key" : "aren't keys"} this suite declares.`;
  // A reserved key reaches only its gated owner, after its gate (D8): never a dashboard, whatever the host.
  const reserved = keyHeaders.find((header) => Object.hasOwn(reservedKeys, header.key));
  if (reserved) return `${reserved.key} is reserved for ${ownerText(reservedKeys[reserved.key]!)}; it never reaches a dashboard.`;
  if (keyHeaders.length === 0) return null;
  // A key goes only to a host the suite declares; a request without keys may go anywhere.
  const declared = domains.filter((domain) => hostMatches(domain, url));
  if (declared.length === 0) {
    return `keys are sent only to the suite's own domains, and ${url.host} isn't one. Declare it under domains: in suite.yaml.`;
  }
  // A domain added since the user last confirmed the safety settings gets no keys until they do (D10).
  if (!declared.some((domain) => keyDomains.includes(domain.toLowerCase()))) return `${url.host} isn't confirmed yet; confirm it in the app first.`;
  return null;
}

/** `api.example.com` matches that host, `*.example.com` any host under example.com; a declared port must match too. */
export function hostMatches(domain: string, url: URL): boolean {
  const [name = '', port] = domain.toLowerCase().split(':');
  const host = url.hostname.toLowerCase();
  const urlPort = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (port !== undefined && port !== urlPort) return false;
  return name.startsWith('*.') ? host.endsWith(name.slice(1)) && host.length > name.length - 1 : host === name;
}
