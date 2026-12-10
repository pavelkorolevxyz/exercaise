import { describe, it, expect, vi, beforeEach } from 'vitest';
import { piperEngine } from '../../../shared/tts';
import type { Workout } from './types';
import {
  VOICE_PHRASES,
  collectWorkoutPhrases,
  prepareExercise,
  formatExerciseAnnouncement,
  getProgressNote,
  getRepWord,
  isSpeaking,
  onSpeechEnd,
  speakCountdown,
  speakExercise,
  speakRepCount,
  speakRestStart,
  speakSetComplete,
  speakTempoPhase,
  speakTimeNote,
  speakWorkoutComplete,
} from './voiceCoach';

describe('voiceCoach', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    piperEngine._resetForTesting();
  });

  describe('formatExerciseAnnouncement', () => {
    it('joins title and description with a period when title has no punctuation', () => {
      expect(
        formatExerciseAnnouncement({
          title: 'Приседания',
          description: 'Спина прямая',
          repeatCount: 10,
          setCount: 2,
          restSeconds: 15,
        }),
      ).toBe('Приседания. Спина прямая');
    });

    it('avoids double punctuation when title already ends with punctuation', () => {
      expect(
        formatExerciseAnnouncement({
          title: 'Планка!',
          description: 'Держи корпус ровно',
          repeatCount: 1,
          setCount: 1,
          restSeconds: 0,
        }),
      ).toBe('Планка! Держи корпус ровно');
    });

    it('returns title only when description is absent', () => {
      expect(
        formatExerciseAnnouncement({
          title: 'Отжимания',
          repeatCount: 10,
          setCount: 2,
          restSeconds: 15,
        }),
      ).toBe('Отжимания');
    });
  });

  describe('getRepWord', () => {
    it('returns Russian words for 1..20 and digits above 20', () => {
      expect(getRepWord(1)).toBe('Раз');
      expect(getRepWord(10)).toBe('Десять');
      expect(getRepWord(20)).toBe('Двадцать');
      expect(getRepWord(21)).toBe('21');
    });
  });

  describe('getProgressNote', () => {
    const ex = (repeatCount: number, setCount = 1) => ({
      title: 'X',
      repeatCount,
      setCount,
      restSeconds: 0,
    });

    it('announces the last set at its first rep', () => {
      expect(getProgressNote(ex(10, 3), 2, 0)).toBe(VOICE_PHRASES.lastSet);
      expect(getProgressNote(ex(10, 3), 1, 0)).toBeNull();
      expect(getProgressNote(ex(10, 1), 0, 0)).toBeNull();
    });

    it('announces halfway when there are many reps', () => {
      expect(getProgressNote(ex(10), 0, 5)).toBe(VOICE_PHRASES.half);
      expect(getProgressNote(ex(9), 0, 5)).toBe(VOICE_PHRASES.half);
      expect(getProgressNote(ex(6), 0, 3)).toBeNull();
    });

    it('announces the last rep when there are at least 5', () => {
      expect(getProgressNote(ex(10), 0, 9)).toBe(VOICE_PHRASES.lastRep);
      expect(getProgressNote(ex(5), 0, 4)).toBe(VOICE_PHRASES.lastRep);
      expect(getProgressNote(ex(4), 0, 3)).toBeNull();
    });

    it('stays silent on ordinary reps', () => {
      expect(getProgressNote(ex(10), 0, 3)).toBeNull();
    });
  });

  describe('collectWorkoutPhrases', () => {
    const workout: Workout = {
      id: 'w1',
      title: 'Test',
      exercises: [
        {
          title: 'Приседания',
          description: 'Спина прямая',
          repeatCount: 10,
          setCount: 2,
          restSeconds: 20,
          tempo: { to: 2, hold: 1, from: 2 },
        },
        {
          title: 'Планка',
          repeatCount: 1,
          setCount: 1,
          restSeconds: 0,
          tempo: { to: 0, hold: 30, from: 0 },
        },
        {
          title: 'Прыжки',
          repeatCount: 3,
          setCount: 2,
          restSeconds: 0,
        },
      ],
    };

    it('returns empty array when voice is disabled', () => {
      expect(collectWorkoutPhrases(workout)).toEqual([]);
    });

    it('prioritizes first exercise, then needed commands, then remaining exercises, then progress notes', () => {
      vi.spyOn(piperEngine, 'getSettings').mockReturnValue({
        enabled: true,
        voiceId: 'ru_RU-irina-medium',
        speakCommands: true,
        speakExercises: true,
        rate: 1.0,
      });

      const phrases = collectWorkoutPhrases(workout);
      expect(phrases[0]).toBe('Приседания. Спина прямая');
      expect(phrases).toContain('Три');
      expect(phrases).toContain('Два');
      expect(phrases).toContain('Один');
      expect(phrases).toContain(VOICE_PHRASES.to);
      expect(phrases).toContain(VOICE_PHRASES.hold);
      expect(phrases).toContain(VOICE_PHRASES.holdStatic);
      expect(phrases).toContain(VOICE_PHRASES.from);
      expect(phrases).toContain(VOICE_PHRASES.rest);
      expect(phrases).toContain(VOICE_PHRASES.setComplete);
      expect(phrases).toContain('Раз');
      expect(phrases).toContain(VOICE_PHRASES.workoutComplete);
      // Progress notes glued to the cue they are spoken with
      expect(phrases).toContain('Половина. Вперёд');
      expect(phrases).toContain('Последнее. Вперёд');
      expect(phrases).toContain('Последний подход. Вперёд');
      expect(phrases).toContain('Последний подход. Раз');
      // 30-second plank and 20-second rest get time notes
      expect(phrases).toContain(VOICE_PHRASES.half);
      expect(phrases).toContain(VOICE_PHRASES.tenSecondsLeft);
      // Без объявления упражнения тренировка молчит, а без заметки звучит обычная команда
      const lastAnnouncement = phrases.indexOf('Прыжки');
      expect(phrases.indexOf('Планка')).toBeLessThan(lastAnnouncement);
      expect(lastAnnouncement).toBeGreaterThan(phrases.indexOf(VOICE_PHRASES.workoutComplete));
      expect(lastAnnouncement).toBeLessThan(phrases.indexOf('Половина. Вперёд'));
      expect(lastAnnouncement).toBeLessThan(phrases.indexOf(VOICE_PHRASES.tenSecondsLeft));
    });

    it('prepares an upcoming exercise announcement ahead of the queue', () => {
      vi.spyOn(piperEngine, 'getSettings').mockReturnValue({
        enabled: true,
        voiceId: 'ru_RU-irina-medium',
        speakCommands: true,
        speakExercises: true,
        rate: 1.0,
      });
      const synth = vi.spyOn(piperEngine, 'synthesize').mockResolvedValue(null);
      prepareExercise(workout.exercises[0]);
      expect(synth).toHaveBeenCalledWith('Приседания. Спина прямая', 'high');
    });

    it('respects speakCommands=false and speakExercises=false toggles', () => {
      vi.spyOn(piperEngine, 'getSettings').mockReturnValue({
        enabled: true,
        voiceId: 'ru_RU-irina-medium',
        speakCommands: false,
        speakExercises: true,
        rate: 1.0,
      });

      const phrases = collectWorkoutPhrases(workout);
      expect(phrases).toEqual(['Приседания. Спина прямая', 'Планка', 'Прыжки']);
    });
  });

  describe('cue speaking helpers', () => {
    beforeEach(() => {
      vi.spyOn(piperEngine, 'getSettings').mockReturnValue({
        enabled: true,
        voiceId: 'ru_RU-irina-medium',
        speakCommands: true,
        speakExercises: true,
        rate: 1.0,
      });
    });

    it('speakTempoPhase uses cachedOnly and never changes playback speed', () => {
      const speakSpy = vi.spyOn(piperEngine, 'speak').mockReturnValue(true);

      expect(speakTempoPhase('to', false)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Вперёд', { cachedOnly: true });

      expect(speakTempoPhase('hold', true)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Работаем', { cachedOnly: true });

      expect(speakTempoPhase('hold', false)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Задержись', { cachedOnly: true });

      expect(speakTempoPhase('from', false)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Назад', { cachedOnly: true });
    });

    it('speakTempoPhase and speakRepCount put the progress note first', () => {
      const speakSpy = vi.spyOn(piperEngine, 'speak').mockReturnValue(true);

      expect(speakTempoPhase('to', false, VOICE_PHRASES.half)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Половина. Вперёд', { cachedOnly: true });

      expect(speakRepCount(10, VOICE_PHRASES.lastRep)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Последнее. Десять', { cachedOnly: true });
    });

    it('speakTimeNote speaks halfway and ten-seconds-left', () => {
      const speakSpy = vi.spyOn(piperEngine, 'speak').mockReturnValue(true);

      expect(speakTimeNote('half')).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Половина', { cachedOnly: true });
      expect(speakTimeNote('tenLeft')).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Осталось десять секунд', { cachedOnly: true });
    });

    it('speakCountdown speaks 3, 2, 1 and ignores other values', () => {
      const speakSpy = vi.spyOn(piperEngine, 'speak').mockReturnValue(true);

      expect(speakCountdown(3)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Три', { cachedOnly: true });
      expect(speakCountdown(4)).toBe(false);
    });

    it('speakRepCount speaks Russian rep numbers with cachedOnly', () => {
      const speakSpy = vi.spyOn(piperEngine, 'speak').mockReturnValue(true);

      expect(speakRepCount(5)).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Пять', { cachedOnly: true });
    });

    it('speaks exercise, rest, setComplete, and workoutComplete', () => {
      const speakSpy = vi.spyOn(piperEngine, 'speak').mockReturnValue(true);

      expect(
        speakExercise({ title: 'Приседания', description: 'Ровно', repeatCount: 10, setCount: 1, restSeconds: 0 }),
      ).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith('Приседания. Ровно');

      expect(speakRestStart()).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith(VOICE_PHRASES.rest);

      expect(speakSetComplete()).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith(VOICE_PHRASES.setComplete);

      expect(speakWorkoutComplete()).toBe(true);
      expect(speakSpy).toHaveBeenCalledWith(VOICE_PHRASES.workoutComplete);
    });
  });

  describe('speech state', () => {
    it('delegates isSpeaking and onSpeechEnd to the engine', () => {
      const speaking = vi.spyOn(piperEngine, 'isSpeaking').mockReturnValue(true);
      const unsubscribe = vi.fn();
      const subscribe = vi.spyOn(piperEngine, 'onSpeechEnd').mockReturnValue(unsubscribe);
      const cb = vi.fn();

      expect(isSpeaking()).toBe(true);
      expect(onSpeechEnd(cb)).toBe(unsubscribe);
      expect(speaking).toHaveBeenCalled();
      expect(subscribe).toHaveBeenCalledWith(cb);
    });
  });
});
