/**
 * Синтез Piper с правкой ударений. Работает только в воркере.
 *
 * TtsSession из @mintplex-labs/piper-tts-web не даёт вмешаться между espeak и
 * нейросетью, поэтому повторяем её конвейер сами: piper_phonemize → правка
 * ударений по словарю → id фонем → ONNX. Модель лежит в том же OPFS-кэше
 * («piper/<файл>»), так что stored() и flush() библиотеки продолжают работать.
 */
import { HF_BASE, ONNX_BASE, PATH_MAP, WASM_BASE } from '@mintplex-labs/piper-tts-web';
import { createPiperPhonemize } from 'piper-phonemize';
import type { InferenceSession } from 'onnxruntime-web';
import { stressedPhonemeIds, type PhonemizeResult } from './stress/stressedPhonemeIds';
import type { RussianVoiceId } from './types';

interface VoiceConfig {
  audio: { sample_rate: number };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  espeak: { voice: string };
  phoneme_id_map: Record<string, number[]>;
  speaker_id_map?: Record<string, number>;
}

export type DownloadProgress = (loaded: number, total: number) => void;

type Ort = typeof import('onnxruntime-web');

let ortPromise: Promise<Ort> | null = null;

function loadOrt(): Promise<Ort> {
  ortPromise ??= import('onnxruntime-web/wasm').then((mod) => {
    const ort = ((mod as { default?: Ort }).default ?? mod) as Ort;
    // Потоки работают только на изолированной странице (COOP/COEP в vite.config.ts и vercel.json).
    // Описание упражнения: 1 поток ~1,9 с, 4 потока ~0,8 с, дальше прирост в пределах шума.
    ort.env.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency);
    ort.env.wasm.wasmPaths = ONNX_BASE;
    return ort;
  });
  return ortPromise;
}

async function piperDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('piper', { create: true });
}

async function readCached(url: string): Promise<Blob | undefined> {
  try {
    const file = await (await piperDir()).getFileHandle(url.split('/').at(-1)!);
    return await file.getFile();
  } catch {
    return undefined;
  }
}

async function writeCached(url: string, blob: Blob): Promise<void> {
  try {
    const file = await (await piperDir()).getFileHandle(url.split('/').at(-1)!, { create: true });
    const writable = await file.createWritable();
    await writable.write(blob);
    await writable.close();
  } catch (err) {
    console.error(err);
  }
}

async function fetchWithProgress(url: string, onProgress?: DownloadProgress): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Не удалось скачать ${url}: ${res.status}`);
  const total = Number(res.headers.get('Content-Length') ?? 0);
  const reader = res.body?.getReader();
  if (!reader) return res.blob();

  const chunks: BlobPart[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  return new Blob(chunks, { type: res.headers.get('Content-Type') ?? undefined });
}

async function getBlob(url: string, onProgress?: DownloadProgress): Promise<Blob> {
  const cached = await readCached(url);
  if (cached) return cached;
  const blob = await fetchWithProgress(url, onProgress);
  await writeCached(url, blob);
  return blob;
}

function phonemize(text: string, voice: string): Promise<PhonemizeResult> {
  // Модуль создаём на каждый вызов, как и библиотека: повторный callMain
  // в одном экземпляре emscripten не поддерживает.
  return new Promise((resolve, reject) => {
    createPiperPhonemize({
      print: (data: string) => resolve(JSON.parse(data) as PhonemizeResult),
      printErr: (message: string) => reject(new Error(message)),
      locateFile: (url: string) => {
        if (url.endsWith('.wasm')) return `${WASM_BASE}.wasm`;
        if (url.endsWith('.data')) return `${WASM_BASE}.data`;
        return url;
      },
    }).then((module: { callMain: (args: string[]) => void }) => {
      module.callMain([
        '-l',
        voice,
        '--input',
        JSON.stringify([{ text }]),
        '--espeak_data',
        '/espeak-ng-data',
      ]);
    }, reject);
  });
}

function pcmToWav(pcm: Float32Array, sampleRate: number): ArrayBuffer {
  const header = 44;
  const view = new DataView(new ArrayBuffer(header + pcm.length * 2));
  const writeAscii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, view.byteLength - 8, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(header + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return view.buffer;
}

export class PiperVoice {
  readonly voiceId: RussianVoiceId;
  private readonly ort: Ort;
  private readonly config: VoiceConfig;
  private readonly session: InferenceSession;

  private constructor(
    voiceId: RussianVoiceId,
    ort: Ort,
    config: VoiceConfig,
    session: InferenceSession,
  ) {
    this.voiceId = voiceId;
    this.ort = ort;
    this.config = config;
    this.session = session;
  }

  static async load(voiceId: RussianVoiceId, onProgress?: DownloadProgress): Promise<PiperVoice> {
    const path = PATH_MAP[voiceId];
    const ort = await loadOrt();
    const config = JSON.parse(
      await (await getBlob(`${HF_BASE}/${path}.json`)).text(),
    ) as VoiceConfig;
    const model = await getBlob(`${HF_BASE}/${path}`, onProgress);
    const session = await ort.InferenceSession.create(await model.arrayBuffer(), {
      executionProviders: ['wasm'],
    });
    const voice = new PiperVoice(voiceId, ort, config, session);
    // Первая фраза после загрузки дороже остальных на ~1,4 с: espeak и ONNX
    // впервые компилируются. Платим это здесь, при старте приложения.
    await voice.synthesize('Раз', 1).catch(() => undefined);
    return voice;
  }

  /**
   * Возвращает WAV (16 бит, моно).
   * lengthScale меньше 1 ускоряет речь, больше 1 замедляет. Высота голоса не меняется.
   */
  async synthesize(text: string, lengthScale = 1): Promise<ArrayBuffer> {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('Пустой текст');

    const phonemes = await phonemize(trimmed, this.config.espeak.voice);
    const ids = stressedPhonemeIds(trimmed, phonemes, this.config.phoneme_id_map);
    const { Tensor } = this.ort;
    const { noise_scale, length_scale, noise_w } = this.config.inference;

    const feeds: Record<string, InstanceType<typeof Tensor>> = {
      input: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new Tensor(
        'float32',
        Float32Array.from([noise_scale, length_scale * lengthScale, noise_w]),
        [3],
      ),
    };
    if (this.config.speaker_id_map && Object.keys(this.config.speaker_id_map).length > 0) {
      feeds.sid = new Tensor('int64', BigInt64Array.from([0n]), [1]);
    }

    const { output } = await this.session.run(feeds);
    return pcmToWav(output.data as Float32Array, this.config.audio.sample_rate);
  }
}
