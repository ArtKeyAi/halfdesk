import type { SiteRead } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import type { ChatToolHooks } from './tools';

/**
 * M11 "Drop your website link", the chat's side: "read my website" or "here's my site" runs the same reader as the setup
 * chat (`setup.readSite`): the page's head, then the person's own agent reads a few key pages and fills the About you
 * profile. Nothing is saved until the person agrees; then company_set saves it.
 */

/** How long site_read waits for the agent's reading before answering "still reading" (the bridge's 120 s rule). */
export const SITE_WAIT_MS = 100_000;

const ReadParams = z.object({ url: z.string().min(3).max(500).describe('The website, as the person gave it (example.com or https://example.com/).') });

/** The read as the chat's agent gets it. */
const forChat = (read: SiteRead) => ({
  readId: read.id,
  url: read.url,
  status: read.status,
  profile: read.profile,
  pages: read.pages,
  model: read.modelLabel,
  progress: read.progress.slice(-5),
  note: read.note,
});

export function siteTools(hooks: ChatToolHooks, waitMs = SITE_WAIT_MS): BridgeTool[] {
  return [
    {
      name: 'site_read',
      description:
        "Reads the person's website for their About you profile (name, what they do, where, who they serve, their voice, logo and colours), when they give it or ask (\"read my website\", \"here's my site\"): the page's head at once, then a quick model reads the home page and a few key pages. Only what the site says: an empty field means it doesn't say. Waits up to 100 s; call it again with the same url to keep waiting. Nothing is saved: show the person what it found, and save it with company_set only when they agree (company_get first, then send every field, keeping theirs where the site says nothing).",
      inputSchema: inputSchema(ReadParams),
      async run(args) {
        const parsed = ReadParams.safeParse(args);
        if (!parsed.success) throw new Error(`Invalid arguments for site_read:\n${z.prettifyError(parsed.error)}`);
        let read = (await hooks.call('setup.readSite', { url: parsed.data.url, ...(hooks.suiteId ? { suiteId: hooks.suiteId } : {}) })) as SiteRead;
        const deadline = Date.now() + waitMs;
        while (read.status === 'reading' && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
          read = (await hooks.call('setup.siteRead', { readId: read.id })) as SiteRead;
        }
        const view = forChat(read);
        if (read.status === 'reading') return { ...view, message: 'Still reading more of the site. Call site_read again with the same url to keep waiting.' };
        // Every address is taken: one that couldn't be read keeps its address, and the person tells you the rest.
        return {
          ...view,
          message:
            read.status === 'done'
              ? "First tell the person, in a few short lines, what was found: what they do, where, who they serve, their voice, and which of these the site doesn't say (empty). Then ask whether to save it; save with company_set only when they agree."
              : `Only part of it: ${read.note ?? ''} Show what there is (at least the address), ask the person for the rest, and save with company_set only when they agree.`,
        };
      },
    },
  ];
}
