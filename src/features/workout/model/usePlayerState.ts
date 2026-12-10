import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Exercise, Workout } from './types';
import * as sound from '../../../shared/sound/SoundCue';
import * as voice from './voiceCoach';

export type Phase = 'reading' | 'countdown' | 'exercise' | 'rest' | 'complete';
export type TempoPhase = 'to' | 'hold' | 'from';

export interface PlayerState {
  phase: Phase;
  exerciseIndex: number;
  setIndex: number;
  repIndex: number;
  tempoPhase: TempoPhase | null;
  tempoSecondsLeft: number;
  restSecondsLeft: number;
  readingSecondsLeft: number;
  countdownSecondsLeft: number;
  isPaused: boolean;
}

function getTempoLabel(phase: TempoPhase, exercise?: Exercise): string {
  if (phase === 'to') return 'Вперёд';
  if (phase === 'from') return 'Назад';
  const isStatic = exercise?.tempo && exercise.tempo.to === 0 && exercise.tempo.from === 0;
  return isStatic ? 'Работаем' : 'Задержись';
}

const RING_COMPLETE_DELAY = 400;

/**
 * Tempo phases shorter than this don't wait for the voice: a new cue interrupts
 * the previous one so fast reps keep their rhythm.
 */
export const FAST_PHASE_SECONDS = 3;

/** Safety cap so a stuck synthesis can never freeze the workout. */
export const MAX_SPEECH_WAIT_MS = 30_000;

/**
 * How a countdown waits for speech:
 * - none: never waits (fast phases)
 * - end: the phase doesn't finish until speech ends
 * - ticks: every second waits for the previous phrase (3-2-1 countdowns)
 */
type SpeechWait = 'none' | 'end' | 'ticks';

function getTempoSpeechWait(exercise: Exercise, phase: TempoPhase): SpeechWait {
  return getTempoSeconds(exercise, phase) >= FAST_PHASE_SECONDS ? 'end' : 'none';
}

/** Says «Половина», «Осталось десять секунд» and 3-2-1 during a long hold. */
function holdAnnouncer(total: number): (secondsLeft: number) => boolean {
  return (secondsLeft) => {
    const note = voice.getTimeNote(total, secondsLeft, 'hold');
    if (note) return voice.speakTimeNote(note);
    if (total >= voice.HOLD_COUNTDOWN_MIN_SECONDS && secondsLeft <= 3) {
      return voice.speakCountdown(secondsLeft);
    }
    return false;
  };
}

/** Says «Осталось десять секунд» during a long rest (3-2-1 is handled separately). */
function restAnnouncer(total: number): (secondsLeft: number) => boolean {
  return (secondsLeft) => {
    const note = voice.getTimeNote(total, secondsLeft, 'rest');
    return note ? voice.speakTimeNote(note) : false;
  };
}

export function getReadingSeconds(description?: string): number {
  if (!description || description.length === 0) return 0;
  return Math.max(4, Math.min(20, Math.ceil(description.length / 15)));
}

function getTempoSeconds(exercise: Exercise, phase: TempoPhase): number {
  if (!exercise.tempo) return phase === 'hold' ? 0 : 1;
  return exercise.tempo[phase] ?? (phase === 'hold' ? 0 : 1);
}

function hasTempo(exercise: Exercise): boolean {
  return !!exercise.tempo;
}

function nextTempoPhase(current: TempoPhase): TempoPhase | null {
  switch (current) {
    case 'to': return 'hold';
    case 'hold': return 'from';
    case 'from': return null;
  }
}

export function usePlayerState(workout: Workout) {
  const exercises = workout.exercises;

  const [state, setState] = useState<PlayerState>({
    phase: 'exercise',
    exerciseIndex: 0,
    setIndex: 0,
    repIndex: 0,
    tempoPhase: null,
    tempoSecondsLeft: 0,
    restSecondsLeft: 0,
    readingSecondsLeft: 0,
    countdownSecondsLeft: 0,
    isPaused: false,
  });

  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; });

  const elapsedSecondsRef = useRef(0);
  const sessionStartRef = useRef('');

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const generationRef = useRef(0);
  const speechWaitCancelRef = useRef<(() => void) | null>(null);
  const startTempoPhaseRef = useRef<(exIdx: number, setIdx: number, repIdx: number, tp: TempoPhase) => void>(() => {});
  const completeRepRef = useRef<(exIdx: number, setIdx: number, repIdx: number) => void>(() => {});
  const startRestRef = useRef<(currentExIdx: number, nextSetIdx: number, nextExIdx?: number, voiceHandledRest?: boolean) => void>(() => {});
  const startExerciseRef = useRef<(exIdx: number, silent?: boolean) => void>(() => {});
  const startCountdownBeforeExerciseRef = useRef<(exIdx: number) => void>(() => {});

  const currentExercise = exercises[state.exerciseIndex];

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      generationRef.current += 1;
      sound.cancelPending();
      voice.stopSpeech();
    };
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (speechWaitCancelRef.current) {
      speechWaitCancelRef.current();
      speechWaitCancelRef.current = null;
    }
    generationRef.current += 1;
  }, []);

  /**
   * Run `fn` once the voice finishes the current phrase (immediately if silent).
   * Cancelled by clearTimer (pause, skip, navigation).
   */
  const afterSpeech = useCallback((fn: () => void) => {
    if (!voice.isSpeaking()) {
      fn();
      return;
    }
    const gen = generationRef.current;
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: () => void = () => {};
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      unsubscribe();
      speechWaitCancelRef.current = null;
      if (generationRef.current === gen) fn();
    };
    speechWaitCancelRef.current = () => {
      settled = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      unsubscribe();
    };
    unsubscribe = voice.onSpeechEnd(finish);
    if (!settled) timeoutId = setTimeout(finish, MAX_SPEECH_WAIT_MS);
  }, []);

  const safeTimeout = useCallback((fn: () => void, ms: number) => {
    const gen = generationRef.current;
    setTimeout(() => {
      if (generationRef.current === gen) fn();
    }, ms);
  }, []);

  /** Create an interval that decrements a state field each second, calling onZero when it reaches 0 */
  const startCountdown = useCallback((config: {
    field: 'tempoSecondsLeft' | 'restSecondsLeft' | 'readingSecondsLeft' | 'countdownSecondsLeft';
    onZero: (state: PlayerState) => void;
    tickSound?: boolean;
    countdownVoice?: boolean;
    speechWait?: SpeechWait;
    /** Speaks a progress note for this second; returns true if something was said. */
    announce?: (secondsLeft: number) => boolean;
    /** Don't count seconds while the voice is still synthesizing the phrase it is about to say. */
    waitWhilePreparing?: boolean;
  }) => {
    const speechWait = config.speechWait ?? 'none';
    let preparingWaitedMs = 0;

    /** One elapsed second. Returns true when the countdown has finished. */
    const tick = (): boolean => {
      const current = stateRef.current;
      if (current.phase === 'exercise' || current.phase === 'rest') {
        elapsedSecondsRef.current += 1;
      }
      if (current[config.field] <= 1) {
        clearTimer();
        setState((s) => ({ ...s, [config.field]: 0 }));
        config.onZero(current);
        return true;
      } else {
        const nextVal = current[config.field] - 1;
        if (config.announce?.(nextVal)) {
          // A progress note replaces the tick for this second
        } else if (config.countdownVoice && nextVal >= 1 && nextVal <= 3) {
          if (!voice.speakCountdown(nextVal) && config.tickSound) {
            sound.secondTick();
          }
        } else if (config.tickSound) {
          sound.secondTick();
        }
        setState((s) => ({ ...s, [config.field]: nextVal }));
        return false;
      }
    };

    const startInterval = () => {
      timerRef.current = setInterval(() => {
        if (
          config.waitWhilePreparing &&
          preparingWaitedMs < MAX_SPEECH_WAIT_MS &&
          voice.isPreparingSpeech()
        ) {
          // Текст на экране, а голос ещё не зазвучал: время не идёт
          preparingWaitedMs += 1000;
          return;
        }
        const atZero = stateRef.current[config.field] <= 1;
        const mustWait = speechWait === 'ticks' || (speechWait === 'end' && atZero);
        if (mustWait && voice.isSpeaking()) {
          // Hold the timer until the phrase is finished, then count this second
          if (timerRef.current) clearInterval(timerRef.current);
          timerRef.current = null;
          afterSpeech(() => {
            if (!tick()) startInterval();
          });
          return;
        }
        tick();
      }, 1000);
    };

    startInterval();
  }, [clearTimer, afterSpeech]);

  const startTempoPhase = useCallback(
    (exIdx: number, setIdx: number, repIdx: number, tp: TempoPhase) => {
      clearTimer();
      const ex = exercises[exIdx];
      const seconds = getTempoSeconds(ex, tp);

      if (seconds <= 0) {
        const next = nextTempoPhase(tp);
        if (next) {
          safeTimeout(() => startTempoPhaseRef.current(exIdx, setIdx, repIdx, next), 0);
        } else {
          safeTimeout(() => completeRepRef.current(exIdx, setIdx, repIdx), 0);
        }
        return;
      }

      // «Половина», «Последнее», «Последний подход» ride along with the cue that starts the rep
      const note = tp === voice.firstActivePhase(ex) ? voice.getProgressNote(ex, setIdx, repIdx) : null;
      const noteArgs: [string] | [] = note ? [note] : [];
      let spokeNote = false;

      if (hasTempo(ex)) {
        const isStatic = ex.tempo!.to === 0 && ex.tempo!.from === 0;
        const spoke = voice.speakTempoPhase(tp, isStatic, ...noteArgs);
        if (!spoke) sound.tempoPhase(tp, isStatic);
        spokeNote = spoke && !!note;
      } else if (tp === 'to') {
        const spoke = voice.speakRepCount(repIdx + 1, ...noteArgs);
        if (!spoke) sound.repTick(repIdx / Math.max(1, ex.repeatCount - 1));
        spokeNote = spoke && !!note;
      }

      setState((s) => ({
        ...s,
        phase: 'exercise',
        exerciseIndex: exIdx,
        setIndex: setIdx,
        repIndex: repIdx,
        tempoPhase: tp,
        tempoSecondsLeft: seconds,
        isPaused: false,
      }));

      startCountdown({
        field: 'tempoSecondsLeft',
        tickSound: true,
        // Even a fast phase waits once for a progress note, so it is heard in full
        speechWait: spokeNote ? 'end' : getTempoSpeechWait(ex, tp),
        announce: holdAnnouncer(seconds),
        onZero: () => {
          const next = nextTempoPhase(tp);
          if (next) {
            safeTimeout(() => startTempoPhaseRef.current(exIdx, setIdx, repIdx, next), RING_COMPLETE_DELAY);
          } else {
            safeTimeout(() => completeRepRef.current(exIdx, setIdx, repIdx), RING_COMPLETE_DELAY);
          }
        },
      });
    },
    [exercises, clearTimer, safeTimeout, startCountdown],
  );

  useEffect(() => { startTempoPhaseRef.current = startTempoPhase; }, [startTempoPhase]);

  const completeRep = useCallback(
    (exIdx: number, setIdx: number, repIdx: number) => {
      const ex = exercises[exIdx];
      const nextRep = repIdx + 1;

      if (nextRep < ex.repeatCount) {
        startTempoPhaseRef.current(exIdx, setIdx, nextRep, 'to');
      } else {
        const nextSet = setIdx + 1;
        if (nextSet < ex.setCount) {
          if (ex.restSeconds > 0) {
            const voiceHandledRest = voice.speakRestStart();
            if (!voiceHandledRest) sound.setComplete();
            startRestRef.current(exIdx, nextSet, undefined, voiceHandledRest);
          } else {
            if (!voice.speakSetComplete()) sound.setComplete();
            startRestRef.current(exIdx, nextSet);
          }
        } else {
          const nextEx = exIdx + 1;
          if (nextEx < exercises.length) {
            if (ex.restSeconds > 0) {
              const voiceHandledRest = voice.speakRestStart();
              if (!voiceHandledRest) sound.setComplete();
              startRestRef.current(exIdx, -1, nextEx, voiceHandledRest);
            } else {
              if (!voice.speakSetComplete()) sound.setComplete();
              startRestRef.current(exIdx, -1, nextEx);
            }
          } else {
            clearTimer();
            if (!voice.speakWorkoutComplete()) sound.workoutComplete();
            setState((s) => ({ ...s, phase: 'complete' }));
          }
        }
      }
    },
    [exercises, clearTimer],
  );

  useEffect(() => { completeRepRef.current = completeRep; }, [completeRep]);

  const startRest = useCallback(
    (currentExIdx: number, nextSetIdx: number, nextExIdx?: number, voiceHandledRest = false) => {
      clearTimer();
      const ex = exercises[currentExIdx];
      const restSec = ex.restSeconds;

      if (restSec <= 0) {
        // Let "Подход завершён" finish before the next set or exercise starts
        if (nextExIdx !== undefined) {
          safeTimeout(() => afterSpeech(() => startExerciseRef.current(nextExIdx)), 0);
        } else {
          safeTimeout(() => afterSpeech(() => startTempoPhaseRef.current(currentExIdx, nextSetIdx, 0, 'to')), 0);
        }
        return;
      }

      if (!voiceHandledRest && !voice.speakRestStart()) {
        sound.restStart();
      }

      setState((s) => ({
        ...s,
        phase: 'rest',
        restSecondsLeft: restSec,
        isPaused: false,
        exerciseIndex: currentExIdx,
        setIndex: nextSetIdx >= 0 ? nextSetIdx - 1 : s.setIndex,
      }));

      startCountdown({
        field: 'restSecondsLeft',
        tickSound: true,
        countdownVoice: true,
        speechWait: 'ticks',
        announce: restAnnouncer(restSec),
        onZero: () => {
          if (nextExIdx !== undefined) {
            safeTimeout(() => startExerciseRef.current(nextExIdx), RING_COMPLETE_DELAY);
          } else {
            safeTimeout(() => startTempoPhaseRef.current(currentExIdx, nextSetIdx, 0, 'to'), RING_COMPLETE_DELAY);
          }
        },
      });
    },
    [exercises, clearTimer, safeTimeout, startCountdown, afterSpeech],
  );

  useEffect(() => { startRestRef.current = startRest; }, [startRest]);

  const COUNTDOWN_SECONDS = 3;

  const startCountdownBeforeExercise = useCallback(
    (exIdx: number) => {
      clearTimer();
      if (!voice.speakCountdown(COUNTDOWN_SECONDS)) {
        sound.secondTick();
      }
      setState((s) => ({
        ...s,
        phase: 'countdown',
        exerciseIndex: exIdx,
        setIndex: 0,
        repIndex: 0,
        countdownSecondsLeft: COUNTDOWN_SECONDS,
        isPaused: false,
      }));

      startCountdown({
        field: 'countdownSecondsLeft',
        tickSound: true,
        countdownVoice: true,
        speechWait: 'ticks',
        onZero: () => {
          safeTimeout(() => startTempoPhaseRef.current(exIdx, 0, 0, 'to'), 0);
        },
      });
    },
    [clearTimer, safeTimeout, startCountdown],
  );

  useEffect(() => { startCountdownBeforeExerciseRef.current = startCountdownBeforeExercise; }, [startCountdownBeforeExercise]);

  /** Синтезируем объявление следующего упражнения, пока идёт текущее. Текущее уже стоит в очереди первым. */
  const prepareNext = useCallback(
    (exIdx: number) => {
      const nextEx = exercises[exIdx + 1];
      if (nextEx) voice.prepareExercise(nextEx);
    },
    [exercises],
  );

  const startExercise = useCallback(
    (exIdx: number, silent = false) => {
      const ex = exercises[exIdx];
      const readingSecs = getReadingSeconds(ex.description);

      if (readingSecs > 0) {
        clearTimer();
        const spoke = voice.speakExercise(ex);
        prepareNext(exIdx);
        if (!silent && !spoke) sound.exerciseStart();
        setState((s) => ({
          ...s,
          phase: 'reading',
          exerciseIndex: exIdx,
          setIndex: 0,
          repIndex: 0,
          readingSecondsLeft: readingSecs,
          isPaused: false,
        }));

        startCountdown({
          field: 'readingSecondsLeft',
          speechWait: 'end',
          waitWhilePreparing: true,
          onZero: () => {
            safeTimeout(() => startCountdownBeforeExerciseRef.current(exIdx), 0);
          },
        });
      } else {
        voice.speakExercise(ex);
        prepareNext(exIdx);
        setState((s) => ({
          ...s,
          exerciseIndex: exIdx,
          setIndex: 0,
          repIndex: 0,
          tempoPhase: 'to',
          tempoSecondsLeft: getTempoSeconds(ex, 'to'),
        }));
        // Start the first rep once the title has been spoken
        safeTimeout(() => afterSpeech(() => startTempoPhaseRef.current(exIdx, 0, 0, 'to')), 300);
      }
    },
    [exercises, clearTimer, safeTimeout, startCountdown, afterSpeech, prepareNext],
  );

  useEffect(() => { startExerciseRef.current = startExercise; }, [startExercise]);

  // Public actions
  const startFromExercise = useCallback((fromIndex: number) => {
    clearTimer();
    voice.stopSpeech();
    elapsedSecondsRef.current = 0;
    sessionStartRef.current = new Date().toISOString();
    startExerciseRef.current(fromIndex, true);
  }, [clearTimer]);

  const start = useCallback(() => {
    startFromExercise(0);
  }, [startFromExercise]);

  const stop = useCallback(() => {
    clearTimer();
    voice.stopSpeech();
  }, [clearTimer]);

  /** Resume the timer for the current phase after a pause */
  const resumeTimer = useCallback((prev: PlayerState) => {
    // Guard: clear orphaned interval from React StrictMode double-invocation
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (prev.phase === 'reading') {
      startCountdown({
        field: 'readingSecondsLeft',
        speechWait: 'end',
        waitWhilePreparing: true,
        onZero: (p) => {
          safeTimeout(() => startCountdownBeforeExerciseRef.current(p.exerciseIndex), 0);
        },
      });
    } else if (prev.phase === 'countdown') {
      startCountdown({
        field: 'countdownSecondsLeft',
        tickSound: true,
        countdownVoice: true,
        speechWait: 'ticks',
        onZero: (p) => {
          safeTimeout(() => startTempoPhaseRef.current(p.exerciseIndex, 0, 0, 'to'), 0);
        },
      });
    } else if (prev.phase === 'exercise' && prev.tempoPhase) {
      startCountdown({
        field: 'tempoSecondsLeft',
        tickSound: true,
        speechWait: getTempoSpeechWait(exercises[prev.exerciseIndex], prev.tempoPhase),
        announce: holdAnnouncer(getTempoSeconds(exercises[prev.exerciseIndex], prev.tempoPhase)),
        onZero: (p) => {
          const next = nextTempoPhase(p.tempoPhase!);
          if (next) {
            safeTimeout(() => startTempoPhaseRef.current(p.exerciseIndex, p.setIndex, p.repIndex, next), 0);
          } else {
            safeTimeout(() => completeRepRef.current(p.exerciseIndex, p.setIndex, p.repIndex), 0);
          }
        },
      });
    } else if (prev.phase === 'rest') {
      startCountdown({
        field: 'restSecondsLeft',
        tickSound: true,
        countdownVoice: true,
        speechWait: 'ticks',
        announce: restAnnouncer(exercises[prev.exerciseIndex].restSeconds),
        onZero: (p) => {
          const ex = exercises[p.exerciseIndex];
          const nextSet = p.setIndex + 1;
          if (nextSet < ex.setCount) {
            safeTimeout(() => startTempoPhaseRef.current(p.exerciseIndex, nextSet, 0, 'to'), 0);
          } else {
            const nextEx = p.exerciseIndex + 1;
            if (nextEx < exercises.length) {
              safeTimeout(() => startExerciseRef.current(nextEx), 0);
            } else {
              if (!voice.speakWorkoutComplete()) sound.workoutComplete();
              setState((s) => ({ ...s, phase: 'complete', restSecondsLeft: 0 }));
            }
          }
        },
      });
    }
  }, [exercises, startCountdown, safeTimeout]);

  const togglePause = useCallback(() => {
    const prev = stateRef.current;
    if (prev.phase === 'complete') return;
    if (prev.isPaused) {
      setState((s) => ({ ...s, isPaused: false }));
      resumeTimer(prev);
    } else {
      clearTimer();
      voice.stopSpeech();
      setState((s) => ({ ...s, isPaused: true }));
    }
  }, [clearTimer, resumeTimer]);

  const skip = useCallback(() => {
    clearTimer();
    voice.stopSpeech();

    const { exerciseIndex: exIdx, setIndex: setIdx, phase } = stateRef.current;
    const ex = exercises[exIdx];

    if (phase === 'reading' || phase === 'countdown') {
      startTempoPhaseRef.current(exIdx, 0, 0, 'to');
    } else if (phase === 'exercise') {
      const nextSet = setIdx + 1;
      if (nextSet < ex.setCount) {
        startRestRef.current(exIdx, nextSet);
      } else {
        const nextEx = exIdx + 1;
        if (nextEx < exercises.length) {
          startRestRef.current(exIdx, -1, nextEx);
        } else {
          if (!voice.speakWorkoutComplete()) sound.workoutComplete();
          setState((s) => ({ ...s, phase: 'complete' }));
        }
      }
    } else if (phase === 'rest') {
      const nextSet = setIdx + 1;
      if (nextSet < ex.setCount) {
        startTempoPhaseRef.current(exIdx, nextSet, 0, 'to');
      } else {
        const nextEx = exIdx + 1;
        if (nextEx < exercises.length) {
          startExerciseRef.current(nextEx, true);
        } else {
          if (!voice.speakWorkoutComplete()) sound.workoutComplete();
          setState((s) => ({ ...s, phase: 'complete' }));
        }
      }
    }
  }, [exercises, clearTimer]);

  const prevExercise = useCallback(() => {
    clearTimer();
    voice.stopSpeech();
    const prevIdx = Math.max(0, stateRef.current.exerciseIndex - 1);
    startExerciseRef.current(prevIdx, true);
  }, [clearTimer]);

  const nextExercise = useCallback(() => {
    clearTimer();
    voice.stopSpeech();
    const nextIdx = stateRef.current.exerciseIndex + 1;
    if (nextIdx < exercises.length) {
      startExerciseRef.current(nextIdx, true);
    } else {
      if (!voice.speakWorkoutComplete()) sound.workoutComplete();
      setState((s) => ({ ...s, phase: 'complete' }));
    }
  }, [exercises.length, clearTimer]);

  const prevSet = useCallback(() => {
    const { exerciseIndex: exIdx, setIndex: setIdx, phase } = stateRef.current;
    if (phase === 'reading' || phase === 'countdown') {
      if (exIdx > 0) {
        clearTimer();
        voice.stopSpeech();
        startExerciseRef.current(exIdx - 1, true);
      }
      return;
    }
    clearTimer();
    voice.stopSpeech();
    if (setIdx > 0) {
      startTempoPhaseRef.current(exIdx, setIdx - 1, 0, 'to');
    } else {
      startExerciseRef.current(exIdx, true);
    }
  }, [clearTimer]);

  const nextSet = useCallback(() => {
    clearTimer();
    voice.stopSpeech();
    const { exerciseIndex: exIdx, setIndex: setIdx, phase } = stateRef.current;
    if (phase === 'reading' || phase === 'countdown') {
      startTempoPhaseRef.current(exIdx, 0, 0, 'to');
      return;
    }
    const ex = exercises[exIdx];
    const nextSetIdx = setIdx + 1;
    if (nextSetIdx < ex.setCount) {
      startTempoPhaseRef.current(exIdx, nextSetIdx, 0, 'to');
    } else {
      const nextEx = exIdx + 1;
      if (nextEx < exercises.length) {
        startExerciseRef.current(nextEx, true);
      } else {
        if (!voice.speakWorkoutComplete()) sound.workoutComplete();
        setState((s) => ({ ...s, phase: 'complete' }));
      }
    }
  }, [exercises, clearTimer]);

  const goToExercise = useCallback((index: number) => {
    if (index >= 0 && index < exercises.length) {
      clearTimer();
      voice.stopSpeech();
      startExerciseRef.current(index, true);
    }
  }, [exercises.length, clearTimer]);

  // Computed values
  const totalReps = currentExercise?.repeatCount ?? 0;
  const totalSets = currentExercise?.setCount ?? 0;
  const ringProgress = useMemo(() => {
    if (state.phase === 'exercise' && state.tempoPhase && currentExercise) {
      const totalTempoTime =
        getTempoSeconds(currentExercise, 'to') +
        getTempoSeconds(currentExercise, 'hold') +
        getTempoSeconds(currentExercise, 'from');
      const phases: TempoPhase[] = ['to', 'hold', 'from'];
      const currentPhaseIdx = phases.indexOf(state.tempoPhase);
      let elapsed = 0;
      for (let i = 0; i < currentPhaseIdx; i++) {
        elapsed += getTempoSeconds(currentExercise, phases[i]);
      }
      const currentPhaseDuration = getTempoSeconds(currentExercise, state.tempoPhase);
      elapsed += currentPhaseDuration - state.tempoSecondsLeft;
      return totalTempoTime > 0 ? elapsed / totalTempoTime : 0;
    }
    if (state.phase === 'rest' && currentExercise) {
      return 1 - state.restSecondsLeft / currentExercise.restSeconds;
    }
    return 0;
  }, [state.phase, state.tempoPhase, state.tempoSecondsLeft, state.restSecondsLeft, currentExercise]);

  return {
    state,
    currentExercise,
    totalReps,
    totalSets,
    ringProgress,
    elapsedSecondsRef,
    sessionStartRef,
    tempoLabel: state.tempoPhase ? getTempoLabel(state.tempoPhase, currentExercise) : null,
    hasTempo: currentExercise ? hasTempo(currentExercise) : false,
    nextExerciseData:
      state.exerciseIndex + 1 < exercises.length
        ? exercises[state.exerciseIndex + 1]
        : null,
    actions: useMemo(() => ({
      start,
      stop,
      startFromExercise,
      togglePause,
      skip,
      prevExercise,
      nextExercise,
      prevSet,
      nextSet,
      goToExercise,
    }), [start, stop, startFromExercise, togglePause, skip, prevExercise, nextExercise, prevSet, nextSet, goToExercise]),
  };
}
