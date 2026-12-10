import { piperEngine } from '../../../shared/tts';
import type { Exercise, Workout } from './types';

export type TempoCuePhase = 'to' | 'hold' | 'from';

const COUNTDOWN_WORDS: Record<number, string> = {
  3: 'Три',
  2: 'Два',
  1: 'Один',
};

const REP_WORDS: readonly string[] = [
  '',
  'Раз',
  'Два',
  'Три',
  'Четыре',
  'Пять',
  'Шесть',
  'Семь',
  'Восемь',
  'Девять',
  'Десять',
  'Одиннадцать',
  'Двенадцать',
  'Тринадцать',
  'Четырнадцать',
  'Пятнадцать',
  'Шестнадцать',
  'Семнадцать',
  'Восемнадцать',
  'Девятнадцать',
  'Двадцать',
];

export const VOICE_PHRASES = {
  to: 'Вперёд',
  from: 'Назад',
  hold: 'Задержись',
  holdStatic: 'Работаем',
  rest: 'Отдых',
  setComplete: 'Подход завершён',
  workoutComplete: 'Тренировка завершена! Отличная работа!',
  half: 'Половина',
  tenSecondsLeft: 'Осталось десять секунд',
  lastRep: 'Последнее',
  lastSet: 'Последний подход',
} as const;

/** Halfway is announced only when a set has at least this many reps. */
export const HALF_REPS_MIN = 8;
/** "Last rep" is announced only when a set has at least this many reps. */
export const LAST_REP_MIN = 5;
/** A timed phase (hold or rest) this long gets "Осталось десять секунд". */
export const TEN_LEFT_MIN_SECONDS = 20;
/** A hold this long gets "Половина". */
export const HALF_HOLD_MIN_SECONDS = 20;
/** A hold this long gets a 3-2-1 countdown at the end. */
export const HOLD_COUNTDOWN_MIN_SECONDS = 10;

export type TimeNote = 'half' | 'tenLeft';

/**
 * Progress note spoken together with the cue that starts a rep:
 * «Последний подход» at the first rep of the last set, «Половина» once half
 * of a long set is done, «Последнее» on the last rep.
 */
export function getProgressNote(exercise: Exercise, setIndex: number, repIndex: number): string | null {
  const reps = exercise.repeatCount;
  if (repIndex === 0 && exercise.setCount > 1 && setIndex === exercise.setCount - 1) {
    return VOICE_PHRASES.lastSet;
  }
  if (reps >= LAST_REP_MIN && repIndex === reps - 1) return VOICE_PHRASES.lastRep;
  if (reps >= HALF_REPS_MIN && repIndex === Math.ceil(reps / 2)) return VOICE_PHRASES.half;
  return null;
}

/** Which time note (if any) to say when `secondsLeft` remain in a phase of `total` seconds. */
export function getTimeNote(total: number, secondsLeft: number, kind: 'hold' | 'rest'): TimeNote | null {
  if (kind === 'hold' && total >= HALF_HOLD_MIN_SECONDS && secondsLeft === Math.ceil(total / 2)) {
    return 'half';
  }
  if (total >= TEN_LEFT_MIN_SECONDS && secondsLeft === 10) return 'tenLeft';
  return null;
}

function withNote(cue: string, note?: string | null): string {
  return note ? `${note}. ${cue}` : cue;
}

function tempoCueText(phase: TempoCuePhase, isStatic?: boolean): string {
  return phase === 'to'
    ? VOICE_PHRASES.to
    : phase === 'from'
      ? VOICE_PHRASES.from
      : isStatic
        ? VOICE_PHRASES.holdStatic
        : VOICE_PHRASES.hold;
}

/** First tempo phase that actually lasts (the one whose cue starts a rep). */
export function firstActivePhase(exercise: Exercise): TempoCuePhase {
  if (!exercise.tempo) return 'to';
  if (exercise.tempo.to > 0) return 'to';
  if (exercise.tempo.hold > 0) return 'hold';
  return 'from';
}

function isStaticTempo(exercise: Exercise): boolean {
  return !!exercise.tempo && exercise.tempo.to === 0 && exercise.tempo.from === 0;
}

export function formatExerciseAnnouncement(exercise: Exercise): string {
  const title = exercise.title.trim();
  const description = exercise.description?.trim();
  if (!description) return title;
  const separator = /[.!?…]$/.test(title) ? ' ' : '. ';
  return `${title}${separator}${description}`;
}

export function getRepWord(repNumber: number): string {
  if (repNumber >= 1 && repNumber < REP_WORDS.length) {
    return REP_WORDS[repNumber];
  }
  return String(repNumber);
}

/** Collect prioritized phrases to pre-synthesize for a workout. */
export function collectWorkoutPhrases(workout: Workout): string[] {
  const settings = piperEngine.getSettings();
  if (!settings.enabled) return [];

  const phrases: string[] = [];

  // 1. First exercise announcement — needed right away
  if (settings.speakExercises && workout.exercises.length > 0) {
    phrases.push(formatExerciseAnnouncement(workout.exercises[0]));
  }

  // 2. Core Type-1 commands actually used by this workout
  if (settings.speakCommands) {
    phrases.push(COUNTDOWN_WORDS[3], COUNTDOWN_WORDS[2], COUNTDOWN_WORDS[1]);

    let needsTo = false;
    let needsFrom = false;
    let needsHold = false;
    let needsStatic = false;
    let needsRest = false;
    let needsSetComplete = false;
    let maxNonTempoReps = 0;

    for (const ex of workout.exercises) {
      if (ex.tempo) {
        if (ex.tempo.to > 0) needsTo = true;
        if (ex.tempo.from > 0) needsFrom = true;
        if (ex.tempo.hold > 0) {
          if (ex.tempo.to === 0 && ex.tempo.from === 0) {
            needsStatic = true;
          } else {
            needsHold = true;
          }
        }
      } else {
        maxNonTempoReps = Math.max(maxNonTempoReps, ex.repeatCount);
      }

      if (ex.restSeconds > 0) {
        needsRest = true;
      } else if (ex.setCount > 1) {
        needsSetComplete = true;
      }
    }

    if (needsTo) phrases.push(VOICE_PHRASES.to);
    if (needsHold) phrases.push(VOICE_PHRASES.hold);
    if (needsStatic) phrases.push(VOICE_PHRASES.holdStatic);
    if (needsFrom) phrases.push(VOICE_PHRASES.from);
    if (needsRest) phrases.push(VOICE_PHRASES.rest);
    if (needsSetComplete) phrases.push(VOICE_PHRASES.setComplete);

    // Pre-synthesize rep counts up to 20 for non-tempo exercises
    const repCap = Math.min(maxNonTempoReps, 20);
    for (let i = 1; i <= repCap; i++) {
      phrases.push(getRepWord(i));
    }

    phrases.push(VOICE_PHRASES.workoutComplete);
  }

  // 3. Remaining exercise announcements in order: without them a whole exercise starts silent
  if (settings.speakExercises) {
    for (let i = 1; i < workout.exercises.length; i++) {
      phrases.push(formatExerciseAnnouncement(workout.exercises[i]));
    }
  }

  // 4. Progress notes last: on a miss the plain cue plays instead
  if (settings.speakCommands) {
    // Progress notes and the exact cue phrases they are glued to
    let needsHalf = false;
    let needsTenLeft = false;
    for (const ex of workout.exercises) {
      for (let set = 0; set < ex.setCount; set++) {
        for (let rep = 0; rep < ex.repeatCount; rep++) {
          const note = getProgressNote(ex, set, rep);
          if (!note) continue;
          const cue = ex.tempo
            ? tempoCueText(firstActivePhase(ex), isStaticTempo(ex))
            : getRepWord(rep + 1);
          phrases.push(withNote(cue, note));
        }
      }
      const holds = ex.tempo ? [ex.tempo.to, ex.tempo.hold, ex.tempo.from] : [];
      for (const total of holds) {
        for (let left = total - 1; left >= 1; left--) {
          const n = getTimeNote(total, left, 'hold');
          if (n === 'half') needsHalf = true;
          if (n === 'tenLeft') needsTenLeft = true;
        }
      }
      if (getTimeNote(ex.restSeconds, 10, 'rest') === 'tenLeft') needsTenLeft = true;
    }
    if (needsHalf) phrases.push(VOICE_PHRASES.half);
    if (needsTenLeft) phrases.push(VOICE_PHRASES.tenSecondsLeft);
  }

  return phrases;
}

export function prefetchWorkout(workout: Workout): Promise<void> {
  const phrases = collectWorkoutPhrases(workout);
  if (phrases.length === 0) return Promise.resolve();
  return piperEngine.prefetch(phrases);
}

export function warmupVoice(): void {
  piperEngine.warmupAudio();
}

export function stopSpeech(): void {
  piperEngine.stop();
}

/** True while a voice phrase is playing or being synthesized for immediate playback. */
export function isSpeaking(): boolean {
  return piperEngine.isSpeaking();
}

/** Run `callback` once the current phrase finishes (right away if silent). Returns unsubscribe. */
export function onSpeechEnd(callback: () => void): () => void {
  return piperEngine.onSpeechEnd(callback);
}

/** True while the voice is synthesizing a phrase it is about to say. */
export function isPreparingSpeech(): boolean {
  return piperEngine.isPreparingSpeech();
}

/** Synthesize an upcoming exercise announcement ahead of the queue, so it plays right away. */
export function prepareExercise(exercise: Exercise): void {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakExercises) return;
  void piperEngine.synthesize(formatExerciseAnnouncement(exercise), 'high');
}

export function speakExercise(exercise: Exercise): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakExercises) return false;
  return piperEngine.speak(formatExerciseAnnouncement(exercise));
}

export function speakCountdown(secondsLeft: number): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  const word = COUNTDOWN_WORDS[secondsLeft];
  if (!word) return false;
  return piperEngine.speak(word, { cachedOnly: true });
}

export function speakTempoPhase(
  phase: TempoCuePhase,
  isStatic?: boolean,
  note?: string | null,
): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  return piperEngine.speak(withNote(tempoCueText(phase, isStatic), note), { cachedOnly: true });
}

export function speakRepCount(repNumber: number, note?: string | null): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  return piperEngine.speak(withNote(getRepWord(repNumber), note), { cachedOnly: true });
}

export function speakTimeNote(note: TimeNote): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  const text = note === 'half' ? VOICE_PHRASES.half : VOICE_PHRASES.tenSecondsLeft;
  return piperEngine.speak(text, { cachedOnly: true });
}

export function speakRestStart(): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  return piperEngine.speak(VOICE_PHRASES.rest);
}

export function speakSetComplete(): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  return piperEngine.speak(VOICE_PHRASES.setComplete);
}

export function speakWorkoutComplete(): boolean {
  const settings = piperEngine.getSettings();
  if (!settings.enabled || !settings.speakCommands) return false;
  return piperEngine.speak(VOICE_PHRASES.workoutComplete);
}
