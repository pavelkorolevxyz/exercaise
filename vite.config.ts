/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Emscripten-фонемайзер Piper лежит в чанке с хешем в имени и не экспортируется пакетом.
// Находим его при сборке, чтобы воркер мог править ударения между espeak и нейросетью.
const piperDist = fileURLToPath(
  new URL('./node_modules/@mintplex-labs/piper-tts-web/dist/', import.meta.url),
)
const piperPhonemizeChunk = readdirSync(piperDist).find(
  (f) => /^piper-.+\.js$/.test(f) && f !== 'piper-tts-web.js',
)
if (!piperPhonemizeChunk) throw new Error('piper-tts-web: не найден чанк с createPiperPhonemize')

// Изоляция страницы разрешает wasm-потоки: нейросеть голоса считает в несколько ядер.
// credentialless не требует CORP-заголовков от CDN, файлы оттуда грузятся как раньше.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
}

// https://vite.dev/config/
export default defineConfig({
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  plugins: [react()],
  resolve: {
    alias: {
      'piper-phonemize': piperDist + piperPhonemizeChunk,
    },
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['@mintplex-labs/piper-tts-web', 'onnxruntime-web'],
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: { modules: { classNameStrategy: 'non-scoped' } },
    coverage: {
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.module.css',
        'src/**/index.ts',
        'src/main.tsx',
        'src/vite-env.d.ts',
        'src/test/**',
        'src/pages/**',
      ],
    },
  },
})
