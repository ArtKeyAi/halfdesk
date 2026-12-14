import { orchestratorApi } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, toolName, type BridgeTool } from '../bridge';
import { CHAT_METHODS, confirmFor, dashboardRefusal, type ChatToolHooks, type Method } from './tools';

/**
 * M9: a plan the user approves once, and buttons after an answer. Each holds exact calls of the chat's own methods,
 * checked here as their tools would check them; the click runs exactly those, as the user's.
 */

const CallArgs = {
  method: z.string().min(1).max(100).describe('A chat call, as its tool is named (keys_delete) or by its method (keys.delete).'),
  params: z.record(z.string(), z.unknown()).optional().describe("The call's arguments, exactly as its tool takes them."),
};

const PlanParams = z.object({
  title: z.string().min(1).max(200).describe('What the plan does, in a few words.'),
  steps: z
    .array(z.object({ title: z.string().min(1).max(200).describe('The step, in the words the user reads.'), ...CallArgs }))
    .min(2)
    .max(10),
});

const ButtonsParams = z.object({
  buttons: z
    .array(
      z.object({
        label: z.string().min(1).max(60).describe('What the button says, for example "Run it".'),
        method: CallArgs.method.optional(),
        params: CallArgs.params,
        say: z.string().min(1).max(2000).optional().describe('Instead of a call: words the click sends as the user\'s message.'),
      }),
    )
    .min(1)
    .max(3),
});

export const PLAN_REPLY =
  "Asked the user to approve the plan on one card in the chat; nothing happens until they click Approve all. Then exactly these calls run, in order, stopping at the first that fails. You will get a note with the outcome.";
export const BUTTONS_REPLY = "The buttons show under your answer. A click is the user's: a call still shows its confirm card if their ask level wants one.";

/**
 * A chat method by its method name or its tool's name, also as the agent sees it (Claude Code calls an MCP tool
 * `mcp__<server>__<tool>`: the Mac test's "chat buttons ✗ Failed" before the retry). Only the chat's own methods: never
 * `suites.confirmSafety`, `app.*`…
 */
export function methodOf(given: string): Method {
  const name = given.trim().replace(/^mcp__.+?__/, '');
  const found = CHAT_METHODS.find((entry) => entry.method === name || toolName(entry.method) === name);
  if (!found) throw new Error(`${given} isn't one of the chat's calls. Use a tool name from your list, such as keys_delete.`);
  return found.method;
}

export function planTools(hooks: ChatToolHooks): BridgeTool[] {
  const fromDashboard = () => hooks.fromDashboard?.() ?? false;
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  /** One call, checked as its tool checks it, and refused as it is in a dashboard's turn. */
  const checked = (given: string, params: unknown): { method: Method; params: unknown } => {
    const method = methodOf(given);
    const args = parse(orchestratorApi[method].params as z.ZodType, toolName(method), params ?? {});
    const refusal = fromDashboard() ? dashboardRefusal(method, args) : null;
    if (refusal) throw new Error(refusal);
    return { method, params: args };
  };

  return [
    {
      name: 'plan_propose',
      description:
        "Proposes several calls at once when two or more of them would each ask the user on a confirm card: one plan card lists them, and the user's one click on Approve all runs exactly these calls, in order, as theirs, stopping at the first that fails. Nothing else is approved by it. Each step: what it does in the user's words (title), and the exact call (method: a tool name from your list, such as keys_delete, and its params). Not for one call: use its tool.",
      inputSchema: inputSchema(PlanParams),
      async run(args) {
        const { title, steps } = parse(PlanParams, 'plan_propose', args);
        const calls = steps.map((step) => checked(step.method, step.params));
        const planned = [];
        for (const [index, step] of steps.entries()) {
          const call = calls[index]!;
          // What the app's own card would say about the call, so the plan shows exactly what each step does.
          const card = await confirmFor(call.method, call.params, hooks.call, fromDashboard());
          planned.push({ title: step.title, detail: card ? [card.title, card.detail].filter(Boolean).join('\n') : null, ...call });
        }
        await hooks.plan(title, planned);
        return PLAN_REPLY;
      },
    },
    {
      name: 'chat_buttons',
      description:
        "Offers up to three buttons under your answer, for the next step the user may want (\"Run it\", \"Schedule it\", \"Add it to the dashboard\"). Each is one exact call (method: a tool name from your list, and its params) or words to send as the user's message (say). A click is the user's; a call still shows its confirm card when their ask level wants one.",
      inputSchema: inputSchema(ButtonsParams),
      async run(args) {
        const { buttons } = parse(ButtonsParams, 'chat_buttons', args);
        const offered = buttons.map(({ label, method, params, say }) => {
          if ((method === undefined) === (say === undefined)) throw new Error(`The button "${label}" needs either a call (method) or words (say), not both.`);
          return say !== undefined ? { label, say } : { label, call: checked(method!, params) };
        });
        await hooks.buttons(offered);
        return BUTTONS_REPLY;
      },
    },
  ];
}
