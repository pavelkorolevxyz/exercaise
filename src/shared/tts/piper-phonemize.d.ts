// Алиас из vite.config.ts на emscripten-модуль внутри @mintplex-labs/piper-tts-web.
// Пакет не экспортирует его наружу, а нам нужен прямой доступ к фонемам.
declare module 'piper-phonemize' {
  export function createPiperPhonemize(moduleArg?: Record<string, unknown>): Promise<{
    callMain: (args: string[]) => void;
  }>;
}
