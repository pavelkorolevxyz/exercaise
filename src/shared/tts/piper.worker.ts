import { flush, stored } from '@mintplex-labs/piper-tts-web';
import { PiperVoice } from './piperVoice';
import {
  RUSSIAN_VOICES,
  type RussianVoiceId,
  type WorkerRequest,
  type WorkerResponse,
} from './types';

const VALID_VOICE_IDS = new Set<string>(RUSSIAN_VOICES.map((v) => v.id));

let activeVoice: PiperVoice | null = null;

// Strict FIFO promise chain: onnxruntime-web WASM throws if two session.run() overlap
let workQueue: Promise<void> = Promise.resolve();

function post(msg: WorkerResponse, transfer?: Transferable[]) {
  const scope = self as unknown as {
    postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
  };
  if (transfer && transfer.length > 0) {
    scope.postMessage(msg, transfer);
  } else {
    scope.postMessage(msg);
  }
}

async function ensureVoice(voiceId: RussianVoiceId): Promise<PiperVoice> {
  if (activeVoice?.voiceId === voiceId) return activeVoice;
  activeVoice = null;
  activeVoice = await PiperVoice.load(voiceId, (loaded, total) => {
    post({ type: 'progress', voiceId, loaded, total });
  });
  return activeVoice;
}

async function handleRequest(req: WorkerRequest): Promise<void> {
  try {
    if (req.type === 'init') {
      await ensureVoice(req.voiceId);
      post({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      return;
    }

    if (req.type === 'predict') {
      const voice = await ensureVoice(req.voiceId);
      const wav = await voice.synthesize(req.text, req.lengthScale);
      post(
        { id: req.id, type: 'predict-done', voiceId: req.voiceId, text: req.text, wav },
        [wav],
      );
      return;
    }

    if (req.type === 'stored') {
      const list = await stored();
      const voices = list.filter((v): v is RussianVoiceId => VALID_VOICE_IDS.has(v));
      post({ id: req.id, type: 'stored-done', voices });
      return;
    }

    if (req.type === 'flush') {
      activeVoice = null;
      await flush();
      post({ id: req.id, type: 'flush-done' });
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({ id: req.id, type: 'error', message });
  }
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  workQueue = workQueue.then(() => handleRequest(req));
});
