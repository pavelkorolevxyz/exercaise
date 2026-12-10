export type RussianVoiceId =
  | 'ru_RU-irina-medium'
  | 'ru_RU-dmitri-medium'
  | 'ru_RU-denis-medium'
  | 'ru_RU-ruslan-medium';

export interface VoiceInfo {
  id: RussianVoiceId;
  name: string;
  gender: 'female' | 'male';
  description: string;
  sizeMb: number;
}

export const RUSSIAN_VOICES: readonly VoiceInfo[] = [
  {
    id: 'ru_RU-irina-medium',
    name: 'Ирина',
    gender: 'female',
    description: 'Чёткий женский голос',
    sizeMb: 60,
  },
  {
    id: 'ru_RU-dmitri-medium',
    name: 'Дмитрий',
    gender: 'male',
    description: 'Спокойный мужской голос',
    sizeMb: 60,
  },
  {
    id: 'ru_RU-denis-medium',
    name: 'Денис',
    gender: 'male',
    description: 'Энергичный мужской голос',
    sizeMb: 60,
  },
  {
    id: 'ru_RU-ruslan-medium',
    name: 'Руслан',
    gender: 'male',
    description: 'Глубокий мужской голос',
    sizeMb: 60,
  },
] as const;

export const DEFAULT_VOICE_ID: RussianVoiceId = 'ru_RU-irina-medium';

export interface VoiceSettings {
  enabled: boolean;
  voiceId: RussianVoiceId;
  speakCommands: boolean;
  speakExercises: boolean;
  rate: number;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: false,
  voiceId: DEFAULT_VOICE_ID,
  speakCommands: true,
  speakExercises: true,
  rate: 1.0,
};

export type VoiceEngineStatus = 'idle' | 'downloading' | 'loading' | 'ready' | 'error';

export interface PrefetchStatus {
  done: number;
  total: number;
}

export interface VoiceEngineSnapshot {
  settings: VoiceSettings;
  status: VoiceEngineStatus;
  downloadProgress: number; // 0..100
  error: string | null;
  cachedVoices: RussianVoiceId[];
  prefetchStatus: PrefetchStatus | null;
  /** Голос синтезирует фразу, которую сейчас скажет. */
  preparingSpeech: boolean;
}

export interface SpeakOptions {
  /** If true, only play if audio is already cached in memory; otherwise start background synthesis and return false. */
  cachedOnly?: boolean;
  /** Override volume multiplier (0..1, multiplied with SoundCue volume). */
  volume?: number;
}

export type WorkerRequestPayload =
  | { type: 'init'; voiceId: RussianVoiceId }
  /**
   * lengthScale = 1 / speech rate. Piper stretches phoneme durations itself,
   * so the pitch stays natural (unlike speeding up playback).
   */
  | { type: 'predict'; voiceId: RussianVoiceId; text: string; lengthScale: number }
  | { type: 'stored' }
  | { type: 'flush' };

export type WorkerRequest = WorkerRequestPayload & { id: number };

export type WorkerResponse =
  | { type: 'progress'; voiceId: RussianVoiceId; loaded: number; total: number }
  | { id: number; type: 'init-done'; voiceId: RussianVoiceId }
  | { id: number; type: 'predict-done'; voiceId: RussianVoiceId; text: string; wav: ArrayBuffer }
  | { id: number; type: 'stored-done'; voices: RussianVoiceId[] }
  | { id: number; type: 'flush-done' }
  | { id: number; type: 'error'; message: string };
