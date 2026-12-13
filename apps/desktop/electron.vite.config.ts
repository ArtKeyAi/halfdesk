import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

/** The commit a build is made from, for Settings → About: CI's own, else git's, else none. */
function buildCommit(): string {
  const fromCi = process.env['GITHUB_SHA']?.slice(0, 7);
  if (fromCi && /^[0-9a-f]{7}$/.test(fromCi)) return fromCi;
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

// Everything is bundled (all packages are devDependencies), so the installed app carries no node_modules.
export default defineConfig({
  main: { define: { __HALFDESK_COMMIT__: JSON.stringify(buildCommit()) } },
  preload: {
    // Sandboxed preloads can't require packages, so bundle everything into one CommonJS file.
    build: { externalizeDeps: false },
  },
  renderer: {
    build: { minify: true },
    plugins: [
      react(),
      tailwindcss(),
      // Development only: the demo dashboard (src/dashboards/demo-frame.htm) is served by Vite, so the dev page may
      // frame its own origin. The built app keeps `frame-src dashboard:` alone.
      {
        name: 'dev-demo-frame',
        apply: 'serve',
        transformIndexHtml: (html: string) => html.replace('frame-src dashboard:', "frame-src dashboard: 'self'"),
      },
    ],
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    // Development only (the dev server's pre-bundling): the suite editor is a lazy chunk, so Vite would find
    // `motion` and CodeMirror on its first open, re-bundle and reload, and that first load throws "Invalid hook call"
    // with two React copies. Listing them up front avoids it. Builds don't use this.
    optimizeDeps: {
      include: [
        'motion/react',
        '@codemirror/autocomplete',
        '@codemirror/commands',
        '@codemirror/lang-javascript',
        '@codemirror/lang-json',
        '@codemirror/lang-markdown',
        '@codemirror/lang-python',
        '@codemirror/lang-yaml',
        '@codemirror/language',
        '@codemirror/legacy-modes/mode/shell',
        '@codemirror/lint',
        '@codemirror/search',
        '@codemirror/state',
        '@codemirror/view',
      ],
    },
  },
});
