import { extensionsPage, type BrowserKind, type BrowserPairing, type BrowserStatus, type BrowserTest } from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only (M10, M12): the browser setup's two steps. "Demo" starts at step 1, unpacked (no store page yet),
 * and the extension "pairs" a few seconds after the extensions page opens; Automatic is Brave, the default browser.
 * "Worst case" has Firefox as the default and picks Chrome, which isn't there, a long folder, long profile names, and a
 * test that fails with Playwright's long error; "Empty" has no suite using it.
 */
export function browserDemo(context: DemoContext): Record<string, Handler> {
  const { mode, emit, sleep } = context;
  const worst = mode === 'worst';
  let pick: BrowserKind | null = worst ? 'chrome' : null;
  let profile: string | null = null;
  const installed: BrowserKind[] = worst ? ['msedge', 'brave'] : ['chrome', 'msedge', 'brave'];
  const systemDefault = worst ? { kind: null, name: 'Firefox' } : { kind: 'brave' as const, name: 'Brave' };
  const inUse = (): BrowserKind => pick ?? systemDefault.kind ?? installed[0]!;
  let paired: BrowserPairing | null = null;
  let code = false;
  let lastTest: BrowserTest | null = null;
  const usedBy =
    mode === 'empty'
      ? []
      : worst
        ? [
            { suiteId: 'sales-desk', name: 'Sales desk for the northern European wholesale accounts and their marketplace listings' },
            { suiteId: 'seo-studio', name: 'SEO studio' },
          ]
        : [{ suiteId: 'sales-desk', name: 'Sales desk' }];
  const found = () => installed.includes(inUse());

  const status = (): BrowserStatus => {
    const state = !found() ? 'no-browser' : paired || code ? (!lastTest ? 'test' : lastTest.ok ? 'ready' : 'failed') : 'install';
    const folder = worst
      ? 'C:\\Users\\Alexandra Konstantinopoulou-Whitfield\\AppData\\Local\\Programs\\Halfdesk\\resources\\browser-extension'
      : 'C:\\Users\\you\\AppData\\Local\\Programs\\Halfdesk\\resources\\browser-extension';
    return {
      browser: inUse(),
      pick,
      systemDefault,
      installed,
      profile,
      profileInUse: profile,
      found: found(),
      extension: paired !== null,
      paired,
      code,
      unsaved: worst,
      lastTest,
      state,
      install: { storeUrl: null, storeWaiting: false, folder, extensionsPage: extensionsPage(inUse()) },
      usedBy,
    };
  };
  const changed = () => {
    const now = status();
    emit({ name: 'browser.changed', payload: now });
    return now;
  };

  return {
    'browser.status': async () => {
      await sleep(80);
      return status();
    },
    'browser.profiles': (async ({ browser: kind }: { browser: BrowserKind }) => {
      await sleep(80);
      const profiles = worst
        ? ['Default', 'Profile 1', 'Profile 2', 'Profile 14'].map((dir, index) => ({ dir, extension: index === 2 }))
        : [{ dir: 'Default', extension: false }, { dir: 'Profile 1', extension: false }];
      return { found: !(worst && kind === 'chrome'), profiles };
    }) as Handler,
    'browser.setProfile': (async (next: { browser: BrowserKind | null; profile: string | null }) => {
      await sleep(150);
      const nextPick = next.browser ?? (next.profile ? inUse() : null);
      if (nextPick !== pick || next.profile !== profile) {
        pick = nextPick;
        profile = next.profile;
        code = false;
        lastTest = null;
      }
      return changed();
    }) as Handler,
    'browser.openStore': async () => {
      await sleep(200);
      setTimeout(() => {
        paired = { extensionId: 'doipelipniampojfeofahkabhklhbfjh', version: '0.7.0', browser: inUse(), at: Date.now() };
        changed();
      }, 3000);
      return status();
    },
    'browser.openManage': async () => {
      await sleep(200);
      return status();
    },
    'browser.setToken': (async ({ token: text }: { token: string }) => {
      await sleep(300);
      if (!/[A-Za-z0-9_-]{20,}/.test(text)) throw new Error("That isn't the extension's connection code. Copy it from the Halfdesk extension's page.");
      code = true;
      lastTest = null;
      return changed();
    }) as Handler,
    'browser.forget': async () => {
      await sleep(200);
      code = false;
      lastTest = null;
      return changed();
    },
    'browser.test': async () => {
      await sleep(1500);
      lastTest = worst
        ? { ok: false, at: Date.now(), error: 'Playwright extension did not connect within 30s after opening the connect page. Make sure the extension is installed in the Chrome profile "Profile 14".' }
        : { ok: true, at: Date.now(), error: null };
      return changed();
    },
  };
}
