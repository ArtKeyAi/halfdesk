import { describe, expect, it } from 'vitest';
import { toManifest } from '../draft';
import { cliCommandsIn } from './cli-uses';

describe("an import's command-line tools", () => {
  it('finds the catalog tools an instruction runs in code, not the ones prose only names', () => {
    const text = [
      'Use the GitHub CLI (gh) when you need it, and say "vercel" in the report.',
      '```bash',
      '$ gh pr create --fill',
      'gcloud auth list',
      '```',
      'Then run `supabase db push` and `colab`.',
    ].join('\n');
    expect(cliCommandsIn(text)).toEqual(['gcloud', 'gh', 'supabase']);
    expect(cliCommandsIn('Deploy with Vercel. Our GitHub page lists the gh commands.')).toEqual([]);
  });

  it('sets each one up as its service with cli: official, out of the tools a run checks for', () => {
    const manifest = toManifest(
      { name: 'Ship it', description: 'Ships the app.', agents: [], requirements: { tools: ['ffmpeg', 'vercel'] } } as never,
      { version: null, author: null, license: null, clis: ['gh'] },
    );
    expect(manifest['services']).toEqual({ github: { cli: 'official' }, vercel: { cli: 'official' } });
    expect(manifest['requirements']).toEqual({ tools: ['ffmpeg'] });
  });
});
