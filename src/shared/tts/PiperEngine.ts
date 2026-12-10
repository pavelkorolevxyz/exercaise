import * as sound from '../sound/SoundCue';
import {
  type PrefetchStatus,
  type RussianVoiceId,
  type SpeakOptions,
  type VoiceEngineSnapshot,
  type VoiceEngineStatus,
  type VoiceSettings,
  type WorkerRequest,
  type WorkerRequestPayload,
  type WorkerResponse,
} from './types';
import { loadVoiceSettings, saveVoiceSettings } from './voiceStorage';
import { createIndexedDbPhraseStore, type PhraseStore } from './phraseStore';
import { STRESS_ENTRIES } from './stress/stressDictionary';

export interface WorkerLike {
  postMessage: (message: WorkerRequest) => void;
  addEventListener: (
    type: 'message' | 'error',
    listener: (event: MessageEvent<WorkerResponse> | ErrorEvent) => void,
  ) => void;
  removeEventListener: (
    type: 'message' | 'error',
    listener: (event: MessageEvent<WorkerResponse> | ErrorEvent) => void,
  ) => void;
  terminate: () => void;
}

type WorkerFactory = () => WorkerLike;

const MAX_CACHE_ENTRIES = 120;

interface PendingWorkerRequest {
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
}

interface SynthJob {
  voiceId: RussianVoiceId;
  /** Speech rate the phrase is synthesized at (part of the cache key). */
  rate: number;
  text: string;
  key: string;
  priority: 'high' | 'low';
  resolve: (buf: AudioBuffer | null) => void;
}

function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL('./piper.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/**
 * Версия сохранённых фраз. Меняется вместе со словарём ударений,
 * чтобы после правки словаря фразы синтезировались заново.
 */
const STORED_PHRASES_VERSION = (() => {
  let h = 0;
  for (const ch of STRESS_ENTRIES.join('|')) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return `v1.${(h >>> 0).toString(36)}`;
})();

function cacheKey(voiceId: RussianVoiceId, rate: number, text: string): string {
  return `${voiceId}@${rate}:${normalizeText(text)}`;
}

class PiperEngine {
  private settings: VoiceSettings = loadVoiceSettings();
  private status: VoiceEngineStatus = 'idle';
  private downloadProgress = 0;
  private error: string | null = null;
  private cachedVoices: RussianVoiceId[] = [];
  private prefetchStatus: PrefetchStatus | null = null;

  private listeners = new Set<() => void>();
  private snapshot: VoiceEngineSnapshot;

  private worker: WorkerLike | null = null;
  private workerFactory: WorkerFactory = defaultWorkerFactory;
  private nextReqId = 1;
  private pending = new Map<number, PendingWorkerRequest>();
  private readyVoiceId: RussianVoiceId | null = null;
  private initPromise: Promise<boolean> | null = null;
  private initVoiceId: RussianVoiceId | null = null;

  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private playbackGen = 0;
  /** playbackGen of an on-demand speak() that is still synthesizing, or null */
  private pendingSpeechGen: number | null = null;
  private speechEndListeners = new Set<() => void>();

  private bufferCache = new Map<string, AudioBuffer>();
  private inFlightSynth = new Map<string, Promise<AudioBuffer | null>>();
  private synthQueue: SynthJob[] = [];
  private isProcessingQueue = false;
  private phraseStore: PhraseStore = createIndexedDbPhraseStore();

  constructor() {
    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): VoiceEngineSnapshot {
    return {
      settings: { ...this.settings },
      status: this.status,
      downloadProgress: this.downloadProgress,
      error: this.error,
      cachedVoices: [...this.cachedVoices],
      prefetchStatus: this.prefetchStatus ? { ...this.prefetchStatus } : null,
      preparingSpeech: this.isPreparingSpeech(),
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  /** Перерисовывает подписчиков, когда фраза начала или закончила синтезироваться. */
  private syncPreparing(): void {
    if (this.snapshot.preparingSpeech !== this.isPreparingSpeech()) this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): VoiceEngineSnapshot => {
    return this.snapshot;
  };

  getSettings(): VoiceSettings {
    return { ...this.settings };
  }

  isEnabled(): boolean {
    return this.settings.enabled;
  }

  isReady(): boolean {
    return (
      this.settings.enabled &&
      this.status === 'ready' &&
      this.readyVoiceId === this.settings.voiceId
    );
  }

  /** Call on first user gesture to unlock AudioContext for voice playback. */
  warmupAudio(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  private getAudioCtx(): AudioContext | null {
    if (typeof AudioContext === 'undefined') return null;
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const w = this.workerFactory();
    w.addEventListener('message', this.handleWorkerMessage);
    w.addEventListener('error', this.handleWorkerError);
    this.worker = w;
    return w;
  }

  private handleWorkerMessage = (event: MessageEvent<WorkerResponse> | ErrorEvent): void => {
    if (!('data' in event)) return;
    const msg = event.data;

    if (msg.type === 'progress') {
      if (msg.voiceId === this.settings.voiceId && this.status !== 'ready') {
        const pct = msg.total > 0 ? Math.min(100, Math.round((msg.loaded / msg.total) * 100)) : 0;
        this.status = pct >= 100 ? 'loading' : 'downloading';
        this.downloadProgress = pct;
        this.emit();
      }
      return;
    }

    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);

    if (msg.type === 'error') {
      entry.reject(new Error(msg.message));
    } else {
      entry.resolve(msg);
    }
  };

  private handleWorkerError = (event: MessageEvent<WorkerResponse> | ErrorEvent): void => {
    const message = 'message' in event && event.message ? event.message : 'Ошибка фонового процесса синтеза речи';
    for (const [, entry] of this.pending) {
      entry.reject(new Error(message));
    }
    this.pending.clear();
    this.status = 'error';
    this.error = message;
    this.initPromise = null;
    this.readyVoiceId = null;
    this.emit();
  };

  private sendWorker(req: WorkerRequestPayload): Promise<WorkerResponse> {
    const worker = this.ensureWorker();
    const id = this.nextReqId++;
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id });
    });
  }

  async refreshCachedVoices(): Promise<RussianVoiceId[]> {
    try {
      const res = await this.sendWorker({ type: 'stored' });
      if (res.type === 'stored-done') {
        this.cachedVoices = res.voices;
        this.emit();
        return res.voices;
      }
    } catch {
      // OPFS may be unavailable in restricted contexts; ignore silently
    }
    return this.cachedVoices;
  }

  /** Поднимает модель при старте приложения, чтобы первая фраза тренировки не ждала загрузки. */
  preload(): void {
    if (this.settings.enabled) void this.ensureReady();
  }

  /** Ensure the currently selected voice model is downloaded & initialized. */
  async ensureReady(): Promise<boolean> {
    if (!this.settings.enabled) return false;
    const targetVoice = this.settings.voiceId;

    if (this.status === 'ready' && this.readyVoiceId === targetVoice) {
      return true;
    }

    if (this.initPromise && this.initVoiceId === targetVoice) {
      return this.initPromise;
    }

    const isCached = this.cachedVoices.includes(targetVoice);
    this.status = isCached ? 'loading' : 'downloading';
    this.downloadProgress = isCached ? 100 : 0;
    this.error = null;
    this.initVoiceId = targetVoice;
    this.emit();

    const promise = (async () => {
      try {
        await this.sendWorker({ type: 'init', voiceId: targetVoice });
        // Ignore stale init if voice changed or disabled mid-flight
        if (!this.settings.enabled || this.settings.voiceId !== targetVoice) {
          return false;
        }
        this.readyVoiceId = targetVoice;
        this.status = 'ready';
        this.downloadProgress = 100;
        this.error = null;
        if (!this.cachedVoices.includes(targetVoice)) {
          this.cachedVoices = [...this.cachedVoices, targetVoice];
        }
        this.emit();
        return true;
      } catch (err) {
        if (this.settings.voiceId !== targetVoice) return false;
        this.readyVoiceId = null;
        this.status = 'error';
        this.error = err instanceof Error ? err.message : 'Не удалось загрузить модель голоса';
        this.emit();
        return false;
      } finally {
        if (this.initVoiceId === targetVoice) {
          this.initPromise = null;
        }
      }
    })();

    this.initPromise = promise;
    return promise;
  }

  updateSettings(partial: Partial<VoiceSettings>): void {
    const prev = this.settings;
    const next: VoiceSettings = { ...prev, ...partial };
    this.settings = next;
    saveVoiceSettings(next);

    if (!next.enabled) {
      this.stop();
      this.dropQueuedPrefetch();
      this.prefetchStatus = null;
      if (this.status === 'error') {
        this.status = 'idle';
        this.error = null;
      }
      this.emit();
      return;
    }

    const voiceChanged = prev.voiceId !== next.voiceId;
    if (voiceChanged) {
      this.stop();
      this.dropQueuedPrefetch();
      this.prefetchStatus = null;
      this.readyVoiceId = null;
      this.status = 'idle';
      this.downloadProgress = 0;
      this.error = null;
    }

    if (prev.rate !== next.rate) {
      // Фразы для старой скорости уже не нужны, не тратим на них время синтеза
      this.dropQueuedPrefetch();
    }

    this.emit();

    if (!prev.enabled || voiceChanged || this.status === 'idle' || this.status === 'error') {
      void this.ensureReady();
    }
  }

  async clearCache(): Promise<void> {
    this.stop();
    this.dropQueuedPrefetch();
    this.bufferCache.clear();
    this.inFlightSynth.clear();
    void this.phraseStore.clear();
    this.prefetchStatus = null;
    this.readyVoiceId = null;
    this.cachedVoices = [];
    this.status = 'idle';
    this.downloadProgress = 0;
    this.error = null;

    if (this.settings.enabled) {
      this.settings = { ...this.settings, enabled: false };
      saveVoiceSettings(this.settings);
    }

    try {
      await this.sendWorker({ type: 'flush' });
    } catch {
      // Ignore flush errors
    }
    this.emit();
  }

  private dropQueuedPrefetch(): void {
    const remaining: SynthJob[] = [];
    for (const job of this.synthQueue) {
      if (job.priority === 'low') {
        this.inFlightSynth.delete(job.key);
        job.resolve(null);
      } else {
        remaining.push(job);
      }
    }
    this.synthQueue = remaining;
  }

  private putCache(key: string, buffer: AudioBuffer): void {
    if (this.bufferCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.bufferCache.keys().next().value;
      if (oldest !== undefined) {
        this.bufferCache.delete(oldest);
      }
    }
    this.bufferCache.set(key, buffer);
  }

  /** Synthesize text (or return cached AudioBuffer). Deduplicates identical requests. */
  synthesize(text: string, priority: 'high' | 'low' = 'high'): Promise<AudioBuffer | null> {
    const normalized = normalizeText(text);
    if (!normalized || !this.settings.enabled) return Promise.resolve(null);

    const voiceId = this.settings.voiceId;
    const rate = this.settings.rate;
    const key = cacheKey(voiceId, rate, normalized);

    const cached = this.bufferCache.get(key);
    if (cached) return Promise.resolve(cached);

    const existing = this.inFlightSynth.get(key);
    if (existing) {
      // Upgrade queued low-priority job to high if requested on demand
      if (priority === 'high') {
        const idx = this.synthQueue.findIndex((j) => j.key === key && j.priority === 'low');
        if (idx >= 0) {
          const [job] = this.synthQueue.splice(idx, 1);
          job.priority = 'high';
          this.insertJob(job);
        }
      }
      return existing;
    }

    const promise = this.loadStored(key).then(
      (stored) =>
        stored ??
        new Promise<AudioBuffer | null>((resolve) => {
          this.insertJob({ voiceId, rate, text: normalized, key, priority, resolve });
          void this.processQueue();
        }),
    );

    this.inFlightSynth.set(key, promise);
    return promise;
  }

  /** Достаёт фразу, синтезированную в прошлых сессиях, без загрузки модели. */
  private async loadStored(key: string): Promise<AudioBuffer | null> {
    const wav = await this.phraseStore.get(`${STORED_PHRASES_VERSION}|${key}`);
    if (!wav) return null;
    const ctx = this.getAudioCtx();
    if (!ctx) return null;
    try {
      const buffer = await ctx.decodeAudioData(wav.slice(0));
      this.putCache(key, buffer);
      this.inFlightSynth.delete(key);
      return buffer;
    } catch {
      return null;
    }
  }

  private insertJob(job: SynthJob): void {
    if (job.priority === 'high') {
      const firstLow = this.synthQueue.findIndex((j) => j.priority === 'low');
      if (firstLow === -1) {
        this.synthQueue.push(job);
      } else {
        this.synthQueue.splice(firstLow, 0, job);
      }
    } else {
      this.synthQueue.push(job);
    }
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessingQueue) return;
    this.isProcessingQueue = true;

    try {
      while (this.synthQueue.length > 0) {
        const job = this.synthQueue.shift()!;
        if (
          !this.settings.enabled ||
          job.voiceId !== this.settings.voiceId ||
          job.rate !== this.settings.rate
        ) {
          this.inFlightSynth.delete(job.key);
          job.resolve(null);
          continue;
        }

        const cached = this.bufferCache.get(job.key);
        if (cached) {
          this.inFlightSynth.delete(job.key);
          job.resolve(cached);
          continue;
        }

        const ready = await this.ensureReady();
        if (!ready || job.voiceId !== this.settings.voiceId) {
          this.inFlightSynth.delete(job.key);
          job.resolve(null);
          continue;
        }

        try {
          const res = await this.sendWorker({
            type: 'predict',
            voiceId: job.voiceId,
            text: job.text,
            lengthScale: 1 / job.rate,
          });
          if (res.type === 'predict-done') {
            const ctx = this.getAudioCtx();
            if (!ctx) {
              this.inFlightSynth.delete(job.key);
              job.resolve(null);
              continue;
            }
            void this.phraseStore.put(`${STORED_PHRASES_VERSION}|${job.key}`, res.wav.slice(0));
            const audioBuffer = await ctx.decodeAudioData(res.wav);
            this.putCache(job.key, audioBuffer);
            this.inFlightSynth.delete(job.key);
            job.resolve(audioBuffer);
          } else {
            this.inFlightSynth.delete(job.key);
            job.resolve(null);
          }
        } catch {
          this.inFlightSynth.delete(job.key);
          job.resolve(null);
        }
      }
    } finally {
      this.isProcessingQueue = false;
    }
  }

  /** Pre-synthesize a list of phrases in the background so playback is instantaneous. */
  async prefetch(texts: string[]): Promise<void> {
    if (!this.settings.enabled) return;
    const voiceId = this.settings.voiceId;
    const unique: string[] = [];
    const seen = new Set<string>();

    for (const raw of texts) {
      const norm = normalizeText(raw);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      if (!this.bufferCache.has(cacheKey(voiceId, this.settings.rate, norm))) {
        unique.push(norm);
      }
    }

    if (unique.length === 0) return;

    let done = 0;
    const total = unique.length;
    this.prefetchStatus = { done: 0, total };
    this.emit();

    await Promise.all(
      unique.map((text) =>
        this.synthesize(text, 'low').then(() => {
          if (this.settings.voiceId !== voiceId || !this.settings.enabled) return;
          done += 1;
          this.prefetchStatus = done >= total ? null : { done, total };
          this.emit();
        }),
      ),
    );

    if (this.prefetchStatus && this.prefetchStatus.done >= this.prefetchStatus.total) {
      this.prefetchStatus = null;
      this.emit();
    }
  }

  /** Stop any currently playing speech and cancel pending unplayed speech requests. */
  stop(): void {
    this.playbackGen += 1;
    this.pendingSpeechGen = null;
    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Already stopped
      }
      this.activeSource = null;
    }
    this.syncPreparing();
    this.notifySpeechEndIfIdle();
  }

  /** True while a phrase is playing or an on-demand phrase is being synthesized for playback. */
  isSpeaking(): boolean {
    return this.activeSource !== null || this.pendingSpeechGen === this.playbackGen;
  }

  /** True while an on-demand phrase is being synthesized and hasn't started playing yet. */
  isPreparingSpeech(): boolean {
    return this.activeSource === null && this.pendingSpeechGen === this.playbackGen;
  }

  /**
   * Call `listener` once the current speech ends (or is stopped).
   * Calls it right away if nothing is speaking. Returns an unsubscribe function.
   */
  onSpeechEnd(listener: () => void): () => void {
    if (!this.isSpeaking()) {
      listener();
      return () => {};
    }
    this.speechEndListeners.add(listener);
    return () => {
      this.speechEndListeners.delete(listener);
    };
  }

  private notifySpeechEndIfIdle(): void {
    if (this.isSpeaking() || this.speechEndListeners.size === 0) return;
    const listeners = [...this.speechEndListeners];
    this.speechEndListeners.clear();
    for (const listener of listeners) listener();
  }

  private playBuffer(buffer: AudioBuffer, opts?: SpeakOptions): boolean {
    const soundSettings = sound.getSettings();
    if (!soundSettings.enabled || !this.settings.enabled) return false;

    const ctx = this.getAudioCtx();
    if (!ctx) return false;

    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Already stopped
      }
      this.activeSource = null;
    }

    const source = ctx.createBufferSource();
    const gainNode = ctx.createGain();
    source.buffer = buffer;
    gainNode.gain.value = (opts?.volume ?? 1.0) * soundSettings.volume;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.onended = () => {
      if (this.activeSource === source) {
        this.activeSource = null;
        this.notifySpeechEndIfIdle();
      }
    };

    this.activeSource = source;
    source.start();
    return true;
  }

  /**
   * Speak a phrase.
   * Returns `true` if speech is handled (either playing immediately from cache or queued to play on demand),
   * or `false` if voice is disabled/muted/not-ready or `cachedOnly` missed cache (caller should fall back to synth cue).
   */
  speak(text: string, opts?: SpeakOptions): boolean {
    const normalized = normalizeText(text);
    if (!normalized || !this.settings.enabled) return false;
    if (!sound.getSettings().enabled) return false;

    const key = cacheKey(this.settings.voiceId, this.settings.rate, normalized);
    const cached = this.bufferCache.get(key);

    if (cached) {
      this.playbackGen += 1;
      const played = this.playBuffer(cached, opts);
      this.notifySpeechEndIfIdle();
      return played;
    }

    if (opts?.cachedOnly) {
      // Trigger low-priority background synthesis so next occurrence hits cache
      if (this.isReady() || this.initPromise) {
        void this.synthesize(normalized, 'low');
      }
      return false;
    }

    // Модель ещё поднимается после запуска: фразу всё равно скажем, как только она будет готова
    if (!this.isReady() && !this.initPromise) {
      return false;
    }

    // Stop any previous speech and synthesize on demand; only play if still current
    this.stop();
    const gen = this.playbackGen;
    this.pendingSpeechGen = gen;
    this.syncPreparing();
    void this.synthesize(normalized, 'high').then((buffer) => {
      if (gen !== this.playbackGen) return;
      this.pendingSpeechGen = null;
      if (buffer) this.playBuffer(buffer, opts);
      this.syncPreparing();
      this.notifySpeechEndIfIdle();
    });
    return true;
  }

  async testVoice(): Promise<boolean> {
    this.warmupAudio();
    const ready = await this.ensureReady();
    if (!ready) return false;
    const sample = 'Приседания. Вперёд, задержись, назад!';
    const buffer = await this.synthesize(sample, 'high');
    if (!buffer) return false;
    this.playbackGen += 1;
    // Play test voice even if player sound mute is off, using volume 1 if enabled
    const ctx = this.getAudioCtx();
    if (!ctx) return false;
    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Already stopped
      }
      this.activeSource = null;
    }
    const source = ctx.createBufferSource();
    const gainNode = ctx.createGain();
    source.buffer = buffer;
    gainNode.gain.value = sound.getSettings().volume;
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.onended = () => {
      if (this.activeSource === source) {
        this.activeSource = null;
        this.notifySpeechEndIfIdle();
      }
    };
    this.activeSource = source;
    source.start();
    return true;
  }

  /** Testing helpers */
  _setWorkerFactoryForTesting(factory: WorkerFactory): void {
    this.workerFactory = factory;
  }

  _setPhraseStoreForTesting(store: PhraseStore): void {
    this.phraseStore = store;
  }

  _resetForTesting(): void {
    this.stop();
    if (this.worker) {
      this.worker.removeEventListener('message', this.handleWorkerMessage);
      this.worker.removeEventListener('error', this.handleWorkerError);
      this.worker.terminate();
      this.worker = null;
    }
    this.workerFactory = defaultWorkerFactory;
    this.pending.clear();
    this.bufferCache.clear();
    this.inFlightSynth.clear();
    this.synthQueue = [];
    this.isProcessingQueue = false;
    this.phraseStore = createIndexedDbPhraseStore();
    this.pendingSpeechGen = null;
    this.speechEndListeners.clear();
    this.readyVoiceId = null;
    this.initPromise = null;
    this.initVoiceId = null;
    this.audioCtx = null;
    this.settings = loadVoiceSettings();
    this.status = 'idle';
    this.downloadProgress = 0;
    this.error = null;
    this.cachedVoices = [];
    this.prefetchStatus = null;
    this.listeners.clear();
    this.snapshot = this.buildSnapshot();
  }
}

export const piperEngine = new PiperEngine();
