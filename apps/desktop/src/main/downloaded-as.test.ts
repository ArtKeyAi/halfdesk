import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NAME_FILE, suiteFromFileName, takeDownloadedSuite } from './downloaded-as';

describe('the suite in a download’s name', () => {
  it('reads it back, also from the names browsers and people make of it', () => {
    for (const name of [
      'Halfdesk-Setup-0.1.5-x64+seo-studio.exe',
      'Halfdesk-Setup-0.1.5-x64+seo-studio (1).exe',
      'Halfdesk-Setup-0.1.5-x64+seo-studio(2).exe',
      'Halfdesk-Setup-0.1.5-x64+seo-studio - Copy (3).exe',
      'Halfdesk-Setup-0.2.0-beta.1-x64+seo-studio.exe',
      'Halfdesk-0.1.5-x86_64+seo-studio.AppImage',
      'Halfdesk-0.1.5-x86_64+seo-studio (1).AppImage',
    ]) {
      expect({ name, slug: suiteFromFileName(name) }).toEqual({ name, slug: 'seo-studio' });
    }
    expect(suiteFromFileName('Halfdesk-Setup-0.1.5-x64+top-10.exe')).toBe('top-10');
  });

  it('finds nothing in a plain name or a bad slug', () => {
    for (const name of [
      'Halfdesk-Setup-0.1.5-x64.exe',
      'Halfdesk-Setup-0.1.5-x64 (1).exe',
      'Halfdesk-Setup-0.1.5-x64+.exe',
      'Halfdesk-Setup-0.1.5-x64+-seo-.exe',
      'Halfdesk-Setup-0.1.5-x64+Seo_Studio.exe',
      'Halfdesk-Setup-0.1.5-x64+a+b.exe',
      `Halfdesk-Setup-0.1.5-x64+${'a'.repeat(65)}.exe`,
      'Halfdesk-Setup-0.1.5-x64+seo-studio.txt',
      'notepad+seo-studio.exe',
      '',
    ]) {
      expect({ name, slug: suiteFromFileName(name) }).toEqual({ name, slug: null });
    }
  });
});

describe('taking it at start', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'halfdesk-downloaded-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const DAY = 24 * 60 * 60 * 1000;

  it('Windows: uses the installer’s note once, and not after a day', () => {
    const start = { platform: 'win32' as const, program: join(dir, 'Halfdesk.exe'), firstStart: false };
    const note = join(dir, NAME_FILE);
    expect(takeDownloadedSuite(start)).toBeNull();
    writeFileSync(note, 'Halfdesk-Setup-0.1.5-x64+seo-studio (1).exe');
    expect(takeDownloadedSuite(start)).toBe('seo-studio');
    expect(takeDownloadedSuite(start)).toBeNull();
    writeFileSync(note, 'Halfdesk-Setup-0.1.5-x64+seo-studio.exe');
    expect(takeDownloadedSuite({ ...start, now: Date.now() + DAY + 1000 })).toBeNull();
    expect(existsSync(note)).toBe(false);
  });

  it('Linux: reads the AppImage’s own name on the very first start only, and not after a day', () => {
    const program = join(dir, 'Halfdesk-0.1.5-x86_64+seo-studio.AppImage');
    writeFileSync(program, '');
    const start = { platform: 'linux' as const, program, firstStart: true };
    expect(takeDownloadedSuite(start)).toBe('seo-studio');
    expect(takeDownloadedSuite({ ...start, firstStart: false })).toBeNull();
    utimesSync(program, new Date(), new Date(Date.now() - DAY - 1000));
    expect(takeDownloadedSuite(start)).toBeNull();
    expect(takeDownloadedSuite({ ...start, program: '/opt/Halfdesk/halfdesk' })).toBeNull();
    expect(takeDownloadedSuite({ ...start, platform: 'darwin' })).toBeNull();
  });
});
