import { trayName } from './api';

/**
 * The app's own words, each in one plain line: the Welcome page lists them in this order, and `Term` shows one where
 * it appears. The chat's system prompt carries its own short glossary (apps/orchestrator/src/chat/prompts.ts).
 */
export const glossary = {
  agent: {
    term: 'Agent',
    definition: 'An AI subscription you already have, such as your Claude or OpenAI subscription, through its program on this computer (Claude Code or Codex). Halfdesk runs suites on it, signed in as you.',
  },
  suite: {
    term: 'AI Suite',
    definition: 'An agent workflow kept in a folder: its SOP, its subagents and its actions. Halfdesk runs it on your own agents.',
  },
  sop: {
    term: 'SOP',
    definition: 'A suite’s standard operating procedure, its AGENTS.md: what the suite is for and how its work runs, stage by stage.',
  },
  workflow: {
    term: 'Workflow',
    definition: 'A task a suite can run: what the orchestrator does and which subagents it may use. The default workflow follows the SOP.',
  },
  orchestrator: {
    term: 'Orchestrator',
    definition:
      'The agent that leads a run: it follows the SOP and hands each part of the work to a subagent.',
  },
  subagent: {
    term: 'Subagents',
    definition: 'The specialist agents a suite defines, each with its own instructions. The orchestrator hands them the work.',
  },
  gate: {
    term: 'Gates',
    definition: 'Points where a run stops for your approval, such as before it pays, publishes, sends or deletes.',
  },
  mode: {
    term: 'Modes',
    definition: 'How much a suite’s agents do without asking. Manual asks before every change or command, Accept edits changes files without asking, and Auto runs without asking. Gates still wait for you.',
  },
  schedule: {
    term: 'Schedules',
    definition: `Run a workflow or an action on a timetable, with fixed inputs. They fire while Halfdesk runs, in the ${trayName} too.`,
  },
  environment: {
    term: 'Environment',
    definition: 'What every suite shares: your keys, your company’s details, MCP servers and tools.',
  },
  context: {
    term: 'Context',
    definition: 'What you tell Halfdesk about your work, as notes, files and web pages: for every suite, one suite or one step.',
  },
} as const;

export type GlossaryWord = keyof typeof glossary;
