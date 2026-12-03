import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execSync} from 'node:child_process';
import path from 'path';
import {defineConfig} from 'vite';

// Version du build (commit court + date) : injectée dans l'application et publiée dans
// version.json, que l'application consulte pour signaler une nouvelle version.
const appVersion = (process.env.GITHUB_SHA ?? execSync('git rev-parse HEAD').toString())
  .trim()
  .slice(0, 7);
const builtAt = new Date().toISOString();

export default defineConfig({
  // Chemins relatifs : le site fonctionne sous /OptiCross-3D/ sur GitHub Pages
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'opticross-version-file',
      apply: 'build',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({version: appVersion, builtAt}),
        });
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILT_AT__: JSON.stringify(builtAt),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
