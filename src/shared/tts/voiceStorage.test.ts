import { describe, it, expect, beforeEach } from 'vitest';
import {
  VOICE_STORAGE_KEY,
  loadVoiceSettings,
  saveVoiceSettings,
} from './voiceStorage';
import { DEFAULT_VOICE_SETTINGS } from './types';

describe('voiceStorage', () => {
  beforeEach(() => {
    localStorage.removeItem(VOICE_STORAGE_KEY);
  });

  it('returns default settings when storage is empty', () => {
    expect(loadVoiceSettings()).toEqual(DEFAULT_VOICE_SETTINGS);
  });

  it('persists and restores valid voice settings', () => {
    const custom = {
      enabled: true,
      voiceId: 'ru_RU-dmitri-medium' as const,
      speakCommands: false,
      speakExercises: true,
      rate: 1.15,
    };
    saveVoiceSettings(custom);
    expect(loadVoiceSettings()).toEqual(custom);
  });

  it('falls back to defaults for invalid voiceId or out-of-range rate', () => {
    localStorage.setItem(
      VOICE_STORAGE_KEY,
      JSON.stringify({
        enabled: true,
        voiceId: 'en_US-unknown',
        rate: 5.0,
        speakCommands: 'nope',
      }),
    );

    expect(loadVoiceSettings()).toEqual({
      enabled: true,
      voiceId: DEFAULT_VOICE_SETTINGS.voiceId,
      speakCommands: true,
      speakExercises: true,
      rate: 1.0,
    });
  });

  it('handles corrupted JSON safely', () => {
    localStorage.setItem(VOICE_STORAGE_KEY, '{not-json');
    expect(loadVoiceSettings()).toEqual(DEFAULT_VOICE_SETTINGS);
  });
});
