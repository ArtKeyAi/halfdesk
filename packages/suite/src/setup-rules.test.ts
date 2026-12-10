import type { ServiceCatalog } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { parseManifest } from './load';
import { isParagraph, setupFindings } from './setup-rules';

const CATALOG: ServiceCatalog = {
  version: 1,
  updated: '2026-12-10',
  services: [
    {
      id: 'elevenlabs',
      title: 'ElevenLabs',
      about: 'Voices and speech from text.',
      domain: 'elevenlabs.io',
      free: true,
      mcp: { url: 'https://mcp.example.com/mcp', transport: 'http', docs: 'https://example.com/docs' },
      key: { fields: [{ env: 'ELEVENLABS_API_KEY', title: 'API key', secret: true }], link: 'https://example.com/keys', steps: ['Copy the key.'], check: null, docs: 'https://example.com/docs' },
    },
    {
      id: 'ghost',
      title: 'Ghost',
      about: 'Publishing.',
      domain: 'ghost.org',
      free: false,
      mcp: null,
      key: { fields: [{ env: 'GHOST_URL', title: 'Site address', secret: false }, { env: 'GHOST_ADMIN_API_KEY', title: 'Admin API key', secret: true }], link: null, steps: ['Copy the key.'], check: null, docs: 'https://example.com/docs' },
    },
  ],
};

function problemsOf(yaml: string) {
  const parsed = parseManifest(yaml);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return setupFindings(parsed.manifest, parsed.lineOf, CATALOG).map(({ severity, line, message }) => ({ severity, line, message }));
}

describe('the setup rules', () => {
  it('passes a suite whose services are needed, offered by MCP first, and have a key page', () => {
    const yaml = `name: Voices
features:
  - { id: voice, title: Voice-overs, unlocks: Reads your scripts aloud., needs: [elevenlabs, pexels] }
services:
  elevenlabs: { mcp: official, key: ELEVENLABS_API_KEY }
  pexels: { title: Pexels, key: PEXELS_API_KEY, link: 'https://www.pexels.com/api/', steps: [Copy your key.] }
keys:
  FFMPEG_PATH: { title: ffmpeg location, secret: false }
`;
    expect(problemsOf(yaml)).toEqual([]);
  });

  it('errors on a key with no page and a service no feature needs, and warns on key-only and on paragraphs', () => {
    const yaml = `name: Voices
description: Makes videos. It writes the script. Then it records a voice-over and cuts the video for you.
features:
  - { id: voice, title: Voice-overs, needs: [elevenlabs] }
services:
  elevenlabs: { key: [ELEVENLABS_API_KEY, ELEVENLABS_VOICE] }
  ghost: { mcp: official, key: GHOST_ADMIN_API_KEY }
  pexels: { key: PEXELS_API_KEY }
keys:
  OLD_TOKEN: { title: Old token }
`;
    expect(problemsOf(yaml)).toEqual(
      expect.arrayContaining([
        { severity: 'error', line: 6, message: "ELEVENLABS_VOICE isn't one of ElevenLabs's keys in the catalog (ELEVENLABS_API_KEY)." },
        { severity: 'warning', line: 6, message: 'ElevenLabs has an official MCP server with sign-in, but the suite only offers a key.' },
        { severity: 'error', line: 7, message: 'No feature needs the service ghost, so people would connect it for nothing.' },
        { severity: 'error', line: 7, message: "The catalog's Ghost has no official MCP server with sign-in." },
        { severity: 'error', line: 8, message: "pexels isn't in the service catalog, so it needs its own title:, link: and steps:." },
        { severity: 'error', line: 10, message: 'OLD_TOKEN belongs to no service, so it has no page to get it and no feature uses it.' },
        { severity: 'warning', line: 2, message: "The suite's description reads as a paragraph, but the setup shows one short line." },
      ]),
    );
  });

  it('never counts steps, and reads two short sentences as a line', () => {
    expect(isParagraph('Free. Unlocks Domain Rating.')).toBe(false);
    expect(isParagraph('Free. Unlocks Domain Rating. In Ahrefs, open Account settings.')).toBe(true);
    const steps = Array.from({ length: 9 }, (_, index) => `Step ${index + 1}: a long line that explains exactly which button to press and what to copy from there.`);
    const yaml = `name: Voices
features:
  - { id: voice, title: Voice-overs, needs: [pexels] }
services:
  pexels: { title: Pexels, key: PEXELS_API_KEY, link: 'https://www.pexels.com/api/', steps: ${JSON.stringify(steps)} }
`;
    expect(problemsOf(yaml)).toEqual([]);
  });
});
