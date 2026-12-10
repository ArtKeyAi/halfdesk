/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
// Modified by Halfdesk (2026): a clean dist/, the two builds in order, and manifest.json, icons/, LICENSE and NOTICE
// copied without vite-plugin-static-copy; rolldownOptions and import.meta.dirname for Vite 8.

import { cp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const outDir = resolve(import.meta.dirname, 'dist');

export default defineConfig({
  plugins: [react()],
  root: resolve(import.meta.dirname, 'src/ui'),
  builder: {
    // The pages, then the service worker, into one dist/ that holds the whole unpacked extension.
    async buildApp(builder) {
      await rm(outDir, { recursive: true, force: true });
      await builder.build(builder.environments.client);
      await builder.build(builder.environments.sw);
      // LICENSE and NOTICE go wherever the extension goes (Apache-2.0 §4).
      for (const name of ['manifest.json', 'icons', 'LICENSE', 'NOTICE'])
        await cp(resolve(import.meta.dirname, name), resolve(outDir, name), { recursive: true });
    },
  },
  environments: {
    client: {
      build: {
        outDir,
        emptyOutDir: false,
        minify: false,
        rolldownOptions: {
          input: [resolve(import.meta.dirname, 'src/ui/connect.html'), resolve(import.meta.dirname, 'src/ui/manage.html')],
          output: {
            entryFileNames: 'lib/ui/[name].js',
            chunkFileNames: 'lib/ui/[name].js',
            assetFileNames: 'lib/ui/[name].[ext]'
          }
        }
      }
    },
    sw: {
      consumer: 'client',
      build: {
        outDir,
        emptyOutDir: false,
        minify: false,
        lib: {
          entry: resolve(import.meta.dirname, 'src/background.ts'),
          fileName: 'lib/background',
          formats: ['es']
        }
      }
    }
  }
});
