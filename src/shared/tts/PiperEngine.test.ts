import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as sound from '../sound/SoundCue';
import { piperEngine, type WorkerLike } from './PiperEngine';
import { VOICE_STORAGE_KEY, saveVoiceSettings } from './voiceStorage';
import { DEFAULT_VOICE_SETTINGS } from './types';
import type { WorkerRequest, WorkerResponse } from './types';
import { createMemoryPhraseStore } from './phraseStore';

// ─── Mock AudioContext ──────────────────────────────────────────

const mockSources: Array<{
  buffer: AudioBuffer | null;
  playbackRate: { value: number };
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}> = [];

const mockGains: Array<{
  gain: { value: number };
  connect: ReturnType<typeof vi.fn>;
}> = [];

class MockAudioContext {
  state = 'running';
  destination = {};
  resume = vi.fn().mockResolvedValue(undefined);
  decodeAudioData = vi.fn(async (buf: ArrayBuffer) => ({ byteLength: buf.byteLength }) as unknown as AudioBuffer);
  createBufferSource = vi.fn(() => {
    const src = {
      buffer: null as AudioBuffer | null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    };
    mockSources.push(src);
    return src;
  });
  createGain = vi.fn(() => {
    const g = {
      gain: { value: 1 },
      connect: vi.fn(),
    };
    mockGains.push(g);
    return g;
  });
}

vi.stubGlobal('AudioContext', MockAudioContext);

// ─── Fake Worker ────────────────────────────────────────────────

class FakeWorker implements WorkerLike {
  sent: WorkerRequest[] = [];
  terminated = false;
  private listeners: Array<(e: MessageEvent<WorkerResponse> | ErrorEvent) => void> = [];
  onPostMessage?: (req: WorkerRequest, worker: FakeWorker) => void;

  postMessage(message: WorkerRequest): void {
    this.sent.push(message);
    this.onPostMessage?.(message, this);
  }

  addEventListener(
    type: 'message' | 'error',
    listener: (e: MessageEvent<WorkerResponse> | ErrorEvent) => void,
  ): void {
    if (type === 'message') this.listeners.push(listener);
  }

  removeEventListener(
    type: 'message' | 'error',
    listener: (e: MessageEvent<WorkerResponse> | ErrorEvent) => void,
  ): void {
    if (type === 'message') {
      this.listeners = this.listeners.filter((l) => l !== listener);
    }
  }

  emit(data: WorkerResponse): void {
    const event = { data } as MessageEvent<WorkerResponse>;
    for (const l of [...this.listeners]) {
      l(event);
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('PiperEngine', () => {
  let fakeWorker: FakeWorker;

  beforeEach(() => {
    localStorage.removeItem(VOICE_STORAGE_KEY);
    mockSources.length = 0;
    mockGains.length = 0;
    sound._resetForTesting();
    piperEngine._resetForTesting();

    fakeWorker = new FakeWorker();
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') {
        w.emit({ type: 'progress', voiceId: req.voiceId, loaded: 50, total: 100 });
        w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      } else if (req.type === 'predict') {
        w.emit({
          id: req.id,
          type: 'predict-done',
          voiceId: req.voiceId,
          text: req.text,
          wav: new ArrayBuffer(16),
        });
      } else if (req.type === 'stored') {
        w.emit({ id: req.id, type: 'stored-done', voices: ['ru_RU-irina-medium'] });
      } else if (req.type === 'flush') {
        w.emit({ id: req.id, type: 'flush-done' });
      }
    };

    piperEngine._setWorkerFactoryForTesting(() => fakeWorker);
  });

  it('starts disabled and idle by default', () => {
    const snap = piperEngine.getSnapshot();
    expect(snap.settings.enabled).toBe(false);
    expect(snap.status).toBe('idle');
    expect(piperEngine.isReady()).toBe(false);
  });

  it('tracks download progress and becomes ready on enable', async () => {
    const statuses: string[] = [];
    const unsub = piperEngine.subscribe(() => {
      statuses.push(piperEngine.getSnapshot().status);
    });

    piperEngine.updateSettings({ enabled: true });
    await flushMicrotasks();

    const snap = piperEngine.getSnapshot();
    expect(snap.status).toBe('ready');
    expect(snap.downloadProgress).toBe(100);
    expect(snap.cachedVoices).toContain('ru_RU-irina-medium');
    expect(statuses).toContain('downloading');
    expect(statuses).toContain('ready');
    unsub();
  });

  it('caches synthesized audio and deduplicates concurrent predict calls', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    const [a, b] = await Promise.all([
      piperEngine.synthesize('Вперёд'),
      piperEngine.synthesize('  Вперёд  '),
    ]);

    expect(a).not.toBeNull();
    expect(a).toBe(b);
    const predictReqs = fakeWorker.sent.filter((r) => r.type === 'predict');
    expect(predictReqs).toHaveLength(1);

    // Subsequent call hits memory cache without worker roundtrip
    const c = await piperEngine.synthesize('Вперёд');
    expect(c).toBe(a);
    expect(fakeWorker.sent.filter((r) => r.type === 'predict')).toHaveLength(1);
  });

  it('speak with cachedOnly returns false on miss and triggers background synth, then plays on hit', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    // First call: not in cache yet -> returns false (caller falls back to synth tone)
    expect(piperEngine.speak('Вперёд', { cachedOnly: true })).toBe(false);
    expect(mockSources).toHaveLength(0);

    // Wait for background synthesis to complete
    await flushMicrotasks();

    // Second call: hits cache -> plays immediately at natural speed
    expect(piperEngine.speak('Вперёд', { cachedOnly: true })).toBe(true);
    expect(mockSources).toHaveLength(1);
    expect(mockSources[0].start).toHaveBeenCalledTimes(1);
    expect(mockSources[0].playbackRate.value).toBe(1);
  });

  it('applies speech rate in synthesis (length scale), never by speeding up playback', async () => {
    piperEngine.updateSettings({ enabled: true, rate: 1.25 });
    await piperEngine.ensureReady();

    await piperEngine.prefetch(['Половина']);
    const predict = fakeWorker.sent.find((r) => r.type === 'predict');
    expect(predict).toMatchObject({ type: 'predict', text: 'Половина', lengthScale: 0.8 });

    expect(piperEngine.speak('Половина', { cachedOnly: true })).toBe(true);
    expect(mockSources[0].playbackRate.value).toBe(1);
  });

  it('re-synthesizes a phrase after the speech rate changes', async () => {
    piperEngine.updateSettings({ enabled: true, rate: 1.0 });
    await piperEngine.ensureReady();
    await piperEngine.prefetch(['Назад']);
    expect(piperEngine.speak('Назад', { cachedOnly: true })).toBe(true);

    piperEngine.updateSettings({ rate: 1.25 });
    expect(piperEngine.speak('Назад', { cachedOnly: true })).toBe(false);
    await flushMicrotasks();
    const predicts = fakeWorker.sent.filter((r) => r.type === 'predict');
    expect(predicts.map((r) => (r as { lengthScale?: number }).lengthScale)).toEqual([1, 0.8]);
  });

  it('keeps synthesized phrases across reloads and plays them without loading the model', async () => {
    const store = createMemoryPhraseStore();
    piperEngine._setPhraseStoreForTesting(store);
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();
    await piperEngine.prefetch(['Вперёд']);
    expect(fakeWorker.sent.filter((r) => r.type === 'predict')).toHaveLength(1);
    expect(store.data.size).toBe(1);

    // «Перезагрузка страницы»: память пустая, настройки и хранилище остались
    piperEngine._resetForTesting();
    piperEngine._setPhraseStoreForTesting(store);
    const freshWorker = new FakeWorker();
    freshWorker.onPostMessage = fakeWorker.onPostMessage;
    piperEngine._setWorkerFactoryForTesting(() => freshWorker);
    piperEngine.updateSettings({ enabled: true, rate: 1 });
    freshWorker.sent.length = 0;

    await piperEngine.prefetch(['Вперёд']);
    expect(freshWorker.sent.filter((r) => r.type === 'predict')).toHaveLength(0);
    expect(piperEngine.speak('Вперёд', { cachedOnly: true })).toBe(true);
  });

  it('never plays a phrase recorded at another speech rate', async () => {
    piperEngine.updateSettings({ enabled: true, rate: 1 });
    await piperEngine.ensureReady();
    await piperEngine.prefetch(['Назад']);

    piperEngine.updateSettings({ rate: 1.2 });
    expect(piperEngine.speak('Назад', { cachedOnly: true })).toBe(false);
    expect(mockSources).toHaveLength(0);
  });

  it('reports a phrase as preparing until it starts playing', async () => {
    let release: (() => void) | null = null;
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') {
        w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      } else if (req.type === 'predict') {
        release = () =>
          w.emit({ id: req.id, type: 'predict-done', voiceId: req.voiceId, text: req.text, wav: new ArrayBuffer(16) });
      }
    };
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    expect(piperEngine.isPreparingSpeech()).toBe(false);
    piperEngine.speak('Длинное описание упражнения');
    await flushMicrotasks();
    expect(piperEngine.isPreparingSpeech()).toBe(true);
    expect(piperEngine.getSnapshot().preparingSpeech).toBe(true);

    release!();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(piperEngine.isPreparingSpeech()).toBe(false);
    expect(piperEngine.isSpeaking()).toBe(true);
  });

  it('loads the model at app start when voice is on', async () => {
    saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, enabled: true });
    piperEngine._resetForTesting();
    piperEngine._setWorkerFactoryForTesting(() => fakeWorker);
    piperEngine.preload();
    await flushMicrotasks();
    expect(fakeWorker.sent.some((r) => r.type === 'init')).toBe(true);
    expect(piperEngine.isReady()).toBe(true);
  });

  it('does not touch the model at app start when voice is off', async () => {
    piperEngine.preload();
    await flushMicrotasks();
    expect(fakeWorker.sent).toHaveLength(0);
  });

  it('speaks on demand while the model is still loading instead of giving up', async () => {
    let finishInit: (() => void) | null = null;
    const onPost = fakeWorker.onPostMessage!;
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') finishInit = () => w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      else onPost(req, w);
    };
    piperEngine.updateSettings({ enabled: true });
    expect(piperEngine.isReady()).toBe(false);

    expect(piperEngine.speak('Ягодичный мост')).toBe(true);
    expect(piperEngine.isPreparingSpeech()).toBe(true);

    finishInit!();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(fakeWorker.sent.some((r) => r.type === 'predict')).toBe(true);
    expect(piperEngine.isSpeaking()).toBe(true);
  });

  it('drops queued phrases for an old speech rate', async () => {
    const releases: Array<() => void> = [];
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') {
        w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      } else if (req.type === 'predict') {
        releases.push(() =>
          w.emit({ id: req.id, type: 'predict-done', voiceId: req.voiceId, text: req.text, wav: new ArrayBuffer(16) }),
        );
      }
    };
    piperEngine.updateSettings({ enabled: true, rate: 1 });
    await piperEngine.ensureReady();

    void piperEngine.prefetch(['А', 'Б', 'В']);
    await flushMicrotasks();
    expect(releases).toHaveLength(1);

    piperEngine.updateSettings({ rate: 1.2 });
    releases[0]();
    await flushMicrotasks();
    await flushMicrotasks();

    const predicts = fakeWorker.sent.filter((r) => r.type === 'predict');
    expect(predicts).toHaveLength(1);
  });

  it('stop() cancels active playback and suppresses in-flight on-demand speak', async () => {
    let releasePredict: (() => void) | null = null;
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') {
        w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      } else if (req.type === 'predict') {
        releasePredict = () => {
          w.emit({
            id: req.id,
            type: 'predict-done',
            voiceId: req.voiceId,
            text: req.text,
            wav: new ArrayBuffer(16),
          });
        };
      }
    };

    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    expect(piperEngine.speak('Приседания')).toBe(true);
    await flushMicrotasks();
    // Cancel before synthesis completes
    piperEngine.stop();
    releasePredict!();
    await flushMicrotasks();

    // Audio was cached, but must NOT have played because it was cancelled
    expect(mockSources).toHaveLength(0);
  });

  it('reports isSpeaking while a cached phrase plays and notifies when it ends', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();
    await piperEngine.synthesize('Отдых');

    expect(piperEngine.isSpeaking()).toBe(false);
    const idleNow = vi.fn();
    piperEngine.onSpeechEnd(idleNow);
    expect(idleNow).toHaveBeenCalledTimes(1);

    expect(piperEngine.speak('Отдых')).toBe(true);
    expect(piperEngine.isSpeaking()).toBe(true);

    const done = vi.fn();
    piperEngine.onSpeechEnd(done);
    expect(done).not.toHaveBeenCalled();

    mockSources[0].onended!();
    expect(piperEngine.isSpeaking()).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('counts pending on-demand synthesis as speaking and releases waiters on stop()', async () => {
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') {
        w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
      }
      // predict never answers
    };
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    expect(piperEngine.speak('Приседания')).toBe(true);
    expect(piperEngine.isSpeaking()).toBe(true);

    const done = vi.fn();
    const cancelled = vi.fn();
    piperEngine.onSpeechEnd(done);
    const unsubscribe = piperEngine.onSpeechEnd(cancelled);
    unsubscribe();

    piperEngine.stop();
    expect(piperEngine.isSpeaking()).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('stays speaking when a new phrase interrupts the previous one', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();
    await piperEngine.synthesize('Три');
    await piperEngine.synthesize('Два');

    piperEngine.speak('Три');
    piperEngine.speak('Два');
    const done = vi.fn();
    piperEngine.onSpeechEnd(done);

    // The interrupted source reports ended later — must not count as idle
    mockSources[0].onended!();
    expect(piperEngine.isSpeaking()).toBe(true);
    expect(done).not.toHaveBeenCalled();

    mockSources[1].onended!();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('respects SoundCue mute setting', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();
    await piperEngine.synthesize('Отдых');

    sound.configure({ enabled: false });
    expect(piperEngine.speak('Отдых')).toBe(false);
    expect(mockSources).toHaveLength(0);
  });

  it('prefetch synthesizes unique phrases and clears prefetchStatus when done', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    await piperEngine.prefetch(['Три', 'Два', 'Три', 'Один']);

    const predicts = fakeWorker.sent.filter((r) => r.type === 'predict');
    expect(predicts).toHaveLength(3);
    expect(piperEngine.getSnapshot().prefetchStatus).toBeNull();
  });

  it('re-initializes when voiceId changes', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    piperEngine.updateSettings({ voiceId: 'ru_RU-dmitri-medium' });
    await flushMicrotasks();

    const inits = fakeWorker.sent.filter((r) => r.type === 'init');
    expect(inits).toHaveLength(2);
    expect(inits[1]).toMatchObject({ type: 'init', voiceId: 'ru_RU-dmitri-medium' });
    expect(piperEngine.getSnapshot().status).toBe('ready');
  });

  it('handles worker init error and recovers on retry', async () => {
    let shouldFail = true;
    fakeWorker.onPostMessage = (req, w) => {
      if (req.type === 'init') {
        if (shouldFail) {
          w.emit({ id: req.id, type: 'error', message: 'Network failed' });
        } else {
          w.emit({ id: req.id, type: 'init-done', voiceId: req.voiceId });
        }
      }
    };

    piperEngine.updateSettings({ enabled: true });
    await flushMicrotasks();

    expect(piperEngine.getSnapshot().status).toBe('error');
    expect(piperEngine.getSnapshot().error).toBe('Network failed');

    shouldFail = false;
    const ok = await piperEngine.ensureReady();
    expect(ok).toBe(true);
    expect(piperEngine.getSnapshot().status).toBe('ready');
    expect(piperEngine.getSnapshot().error).toBeNull();
  });

  it('clearCache flushes OPFS and disables voice', async () => {
    piperEngine.updateSettings({ enabled: true });
    await piperEngine.ensureReady();

    await piperEngine.clearCache();

    expect(fakeWorker.sent.some((r) => r.type === 'flush')).toBe(true);
    expect(piperEngine.getSnapshot().settings.enabled).toBe(false);
    expect(piperEngine.getSnapshot().cachedVoices).toEqual([]);
  });
});
