import {
  DEFAULT_VOICE_ID,
  DEFAULT_VOICE_SETTINGS,
  RUSSIAN_VOICES,
  type RussianVoiceId,
  type VoiceSettings,
} from './types';

export const VOICE_STORAGE_KEY = 'exercaise_voice_settings';

const VALID_VOICE_IDS = new Set<string>(RUSSIAN_VOICES.map((v) => v.id));

function isRussianVoiceId(value: unknown): value is RussianVoiceId {
  return typeof value === 'string' && VALID_VOICE_IDS.has(value);
}

export function loadVoiceSettings(): VoiceSettings {
  try {
    const raw = localStorage.getItem(VOICE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOICE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_VOICE_SETTINGS.enabled,
      voiceId: isRussianVoiceId(parsed.voiceId) ? parsed.voiceId : DEFAULT_VOICE_ID,
      speakCommands:
        typeof parsed.speakCommands === 'boolean'
          ? parsed.speakCommands
          : DEFAULT_VOICE_SETTINGS.speakCommands,
      speakExercises:
        typeof parsed.speakExercises === 'boolean'
          ? parsed.speakExercises
          : DEFAULT_VOICE_SETTINGS.speakExercises,
      rate:
        typeof parsed.rate === 'number' && Number.isFinite(parsed.rate) && parsed.rate >= 0.75 && parsed.rate <= 1.5
          ? parsed.rate
          : DEFAULT_VOICE_SETTINGS.rate,
    };
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  try {
    localStorage.setItem(VOICE_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
