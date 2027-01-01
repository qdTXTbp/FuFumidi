import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// A public source bundle can omit recordings. Keep development, preview
// and desktop builds on the same text-only lesson UI in that checkout.
const textOnly = process.env.FUFUMIDI_WITHOUT_GUIDE_VOICE === '1'
  || !existsSync(fileURLToPath(new URL('./public/guide-voice', import.meta.url)))
  || existsSync(fileURLToPath(new URL('./guide-text-only', import.meta.url)));
const publicDir = fileURLToPath(new URL('./public', import.meta.url));
const textGuide = {
  name: 'text-only-guide',
  transformIndexHtml() {
    return [{tag:'meta', attrs:{name:'fufumidi-guide', content:'text-only'}, injectTo:'head-prepend'}];
  },
  writeBundle({ dir }) {
    // Exclude clips at copy time; never modify the original recordings.
    if (!dir) throw Error('Missing renderer output directory');
    cpSync(publicDir, dir, { recursive:true, filter:src=>resolve(src)!==resolve(publicDir,'guide-voice') });
  },
};

// P0-7：版本/构建时间只在**构建时**注入一次，前端不再各写一份版本号。
//   frontend/package.json 的 version 是唯一来源（发布脚本 npm version 会同步改它）。
const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8'));

// 构建产物输出到 ../renderer/dist（Electron 主进程从这里加载），
// 开发模式跑 Vite dev server（main.js 通过 FUFUMIDI_DEV_UI=1 加载）。
export default defineConfig({
  base: './',
  plugins: [vue(), textOnly && textGuide, {
    name: 'shell-artwork',
    generateBundle() {
      for (const ext of ['ico', 'png']) this.emitFile({
        type: 'asset', fileName: 'app-icon.' + ext,
        source: readFileSync(new URL('../build/icon.' + ext, import.meta.url)),
      });
    },
  }],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // MIDI workers send error codes. Only the window translates them. Keep the
  // Vue runtime and dictionaries out of the validation worker's dependency tree.
  worker: {
    plugins: () => [{
      name: 'midi-worker-messages',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === './i18n.js' && (importer?.endsWith('/core/midi_deps.js') || importer?.endsWith('/core/analysis.js'))) {
          return '\0midi-worker-messages';
        }
      },
      load(id) {
        if (id === '\0midi-worker-messages') return 'export const t = message => message;';
      },
    }],
  },
  build: {
    outDir: fileURLToPath(new URL('../renderer/dist', import.meta.url)),
    emptyOutDir: true,
    copyPublicDir: !textOnly,
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks: {
          vue: ['vue'],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
