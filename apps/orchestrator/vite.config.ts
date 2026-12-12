import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build as esbuild } from 'esbuild';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { keyringBindingName } from './src/keychain';

/**
 * The keychain is a native module, which can't be bundled. Copy this platform's prebuilt
 * file next to the bundle, where `src/keychain.ts` loads it.
 */
function copyKeyringBinding(): Plugin {
  return {
    name: 'copy-keyring-binding',
    apply: 'build',
    closeBundle() {
      const file = keyringBindingName();
      const platformPackage = `@napi-rs/keyring-${file.replace(/^keyring\.|\.node$/g, '')}`;
      const fromKeyring = createRequire(createRequire(import.meta.url).resolve('@napi-rs/keyring'));
      const source = join(dirname(fromKeyring.resolve(`${platformPackage}/package.json`)), file);
      mkdirSync('dist', { recursive: true });
      copyFileSync(source, join('dist', file));
    },
  };
}

/**
 * esbuild compiles suite dashboards (M5). Its JS API is bundled; its binary can't be, so this platform's binary is
 * copied next to the bundle. Main points `ESBUILD_BINARY_PATH` at it when it forks the orchestrator. The JS API and
 * the binary must come from the same esbuild version (it checks).
 */
export const ESBUILD_BINARY = process.platform === 'win32' ? 'esbuild.exe' : 'esbuild';

function copyEsbuildBinary(): Plugin {
  return {
    name: 'copy-esbuild-binary',
    apply: 'build',
    closeBundle() {
      const fromEsbuild = createRequire(createRequire(import.meta.url).resolve('esbuild'));
      const platformPackage = `@esbuild/${process.platform}-${process.arch}`;
      const root = dirname(fromEsbuild.resolve(`${platformPackage}/package.json`));
      const source = join(root, process.platform === 'win32' ? 'esbuild.exe' : join('bin', 'esbuild'));
      mkdirSync('dist', { recursive: true });
      copyFileSync(source, join('dist', ESBUILD_BINARY));
      // The kit's class list, for the build's "unknown class" warnings. Built by packages/dashboard (turbo builds it first).
      const classes = join('..', '..', 'packages', 'dashboard', 'dist', 'classes.json');
      if (existsSync(classes)) copyFileSync(classes, join('dist', 'classes.json'));
    },
  };
}

/**
 * M10: Playwright MCP, which drives the person's own browser through its extension. It loads its files at run time, so
 * it can't be bundled: `@playwright/mcp` and `playwright-core` (Apache-2.0, plain JS, no browser download) are copied
 * whole, licences included, to `dist/playwright-mcp/node_modules/`. The orchestrator runs its `cli.js` with the app's
 * own binary as Node (`src/browser/server.ts`).
 */
export const PLAYWRIGHT_MCP_DIR = 'playwright-mcp';

function copyPlaywrightMcp(): Plugin {
  return {
    name: 'copy-playwright-mcp',
    apply: 'build',
    closeBundle() {
      const fromHere = createRequire(import.meta.url);
      const mcp = dirname(fromHere.resolve('@playwright/mcp/package.json'));
      const core = dirname(createRequire(join(mcp, 'package.json')).resolve('playwright-core/package.json'));
      const target = join('dist', PLAYWRIGHT_MCP_DIR, 'node_modules');
      rmSync(join('dist', PLAYWRIGHT_MCP_DIR), { recursive: true, force: true });
      // pnpm's own `node_modules/.bin` shims inside a package folder aren't part of it.
      const filter = (source: string) => !/[\\/]node_modules$/.test(source);
      cpSync(mcp, join(target, '@playwright', 'mcp'), { recursive: true, dereference: true, filter });
      cpSync(core, join(target, 'playwright-core'), { recursive: true, dereference: true, filter });
    },
  };
}

/**
 * M12: the browser extension's native messaging host. The orchestrator keeps its own copy in the data folder (bundled
 * with `?raw`); this one, next to the bundle, is what the Windows installer's wrappers run. browser-ready: the
 * installer's manifests and wrappers (`dist/browser-host`, registered by apps/desktop/build/installer.nsh) are made
 * here from the extension ids, so publishing to a store changes one line.
 */
function copyBrowserHost(): Plugin {
  return {
    name: 'copy-browser-host',
    apply: 'build',
    async closeBundle() {
      mkdirSync(join('dist', 'browser-host'), { recursive: true });
      copyFileSync(join('src', 'browser', 'halfdesk-browser-host.mjs'), join('dist', 'halfdesk-browser-host.mjs'));
      // The config can't import the workspace's TypeScript packages, so the files' module is bundled on its own here.
      const entry = "export { installerHostFiles, HOST_PLACES } from './src/browser/host-files'; export { browserExtensionIds } from '@halfdesk/types';";
      const built = await esbuild({ stdin: { contents: entry, resolveDir: '.', loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false });
      const files = (await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0]!.text).toString('base64')}`)) as typeof import('./src/browser/host-files') &
        typeof import('@halfdesk/types');
      for (const { file, text } of files.installerHostFiles(files.browserExtensionIds(), files.HOST_PLACES.win32)) writeFileSync(join('dist', 'browser-host', file), text);
    },
  };
}

// One self-contained ESM file (plus the keychain's and esbuild's native files), so the installed app needs no node_modules.
export default defineConfig({
  plugins: [copyKeyringBinding(), copyEsbuildBinary(), copyPlaywrightMcp(), copyBrowserHost()],
  build: {
    ssr: 'src/index.ts',
    outDir: 'dist',
    emptyOutDir: true,
    target: 'node24',
    minify: false,
    sourcemap: true,
    rolldownOptions: {
      output: { format: 'es', entryFileNames: 'index.mjs' },
    },
  },
  ssr: { noExternal: true, target: 'node' },
  // Many tests drive real git checkpoints, which take seconds on a busy Windows machine; 5 s timed out under load.
  test: { testTimeout: 30_000 },
});
