import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePlayerState, MAX_SPEECH_WAIT_MS } from './usePlayerState';
import * as sound from '../../../shared/sound/SoundCue';
import * as voice from './voiceCoach';
import type { Workout } from './types';

const speech = vi.hoisted(() => ({
  speaking: false,
  preparing: false,
  listeners: new Set<() => void>(),
}));

function finishSpeech() {
  speech.speaking = false;
  const listeners = [...speech.listeners];
  speech.listeners.clear();
  for (const l of listeners) l();
}

vi.mock('../../../shared/sound/SoundCue', () => ({
  repTick: vi.fn(),
  exerciseStart: vi.fn(),
  restStart: vi.fn(),
  tempoPhase: vi.fn(),
  workoutComplete: vi.fn(),
  cancelPending: vi.fn(),
  setComplete: vi.fn(),
  secondTick: vi.fn(),
  configure: vi.fn(),
  getSettings: vi.fn(() => ({ enabled: true, volume: 1.0, preset: 'classic' })),
  warmup: vi.fn(),
}));

vi.mock('./voiceCoach', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./voiceCoach')>()),
  speakExercise: vi.fn(() => true),
  speakCountdown: vi.fn(() => true),
  speakTempoPhase: vi.fn(() => true),
  speakRepCount: vi.fn(() => true),
  speakRestStart: vi.fn(() => true),
  speakSetComplete: vi.fn(() => true),
  speakWorkoutComplete: vi.fn(() => true),
  speakTimeNote: vi.fn(() => true),
  stopSpeech: vi.fn(() => finishSpeech()),
  warmupVoice: vi.fn(),
  prefetchWorkout: vi.fn(),
  isSpeaking: vi.fn(() => speech.speaking),
  isPreparingSpeech: vi.fn(() => speech.preparing),
  prepareExercise: vi.fn(),
  onSpeechEnd: vi.fn((cb: () => void) => {
    if (!speech.speaking) {
      cb();
      return () => {};
    }
    speech.listeners.add(cb);
    return () => {
      speech.listeners.delete(cb);
    };
  }),
}));

const workout: Workout = {
  id: 'vw1',
  title: 'Voice Workout',
  exercises: [
    {
      title: 'Приседания',
      description: 'Держи спину прямо',
      repeatCount: 1,
      setCount: 2,
      restSeconds: 4,
      tempo: { to: 2, hold: 1, from: 2 },
    },
  ],
};

describe('usePlayerState with voice coach enabled', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    speech.speaking = false;
    speech.preparing = false;
    speech.listeners.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('speaks exercise, countdown, tempo phases, rest, and suppresses redundant synth beeps', () => {
    const { result } = renderHook(() => usePlayerState(workout));

    act(() => {
      result.current.actions.start();
    });

    // Reading phase: speaks title + description
    expect(voice.speakExercise).toHaveBeenCalledWith(workout.exercises[0]);
    expect(sound.exerciseStart).not.toHaveBeenCalled();

    // Finish 4s reading (tick by tick so stateRef updates) -> enters 3s countdown
    for (let i = 0; i < 4; i++) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    }
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(voice.speakCountdown).toHaveBeenCalledWith(3);

    // 3 -> 2 -> 1
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(voice.speakCountdown).toHaveBeenCalledWith(2);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(voice.speakCountdown).toHaveBeenCalledWith(1);

    // Countdown ends -> tempo 'to' (2s)
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(voice.speakTempoPhase).toHaveBeenCalledWith('to', false);
    expect(sound.tempoPhase).not.toHaveBeenCalled();

    // Advance through 'to' (2s + 400ms), 'hold' (1s + 400ms), 'from' (2s + 400ms) -> rest
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(400); });
    expect(voice.speakTempoPhase).toHaveBeenCalledWith('hold', false);

    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(400); });
    expect(voice.speakTempoPhase).toHaveBeenCalledWith('from', false);

    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(400); });
    expect(voice.speakRestStart).toHaveBeenCalledTimes(1);
    expect(sound.setComplete).not.toHaveBeenCalled();
    expect(sound.restStart).not.toHaveBeenCalled();

    // Rest countdown 4 -> 3 -> 2 -> 1 speaks final 3 seconds
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(voice.speakCountdown).toHaveBeenLastCalledWith(1);
  });

  it('stops speech on pause and navigation', () => {
    const { result } = renderHook(() => usePlayerState(workout));

    act(() => {
      result.current.actions.start();
    });
    vi.mocked(voice.stopSpeech).mockClear();

    act(() => {
      result.current.actions.togglePause();
    });
    expect(voice.stopSpeech).toHaveBeenCalledTimes(1);
  });
});

function tick(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function seconds(n: number) {
  for (let i = 0; i < n; i++) tick(1000);
}

/** Make a speak* mock start a phrase that keeps playing until finishSpeech(). */
function holdSpeech(fn: (...args: never[]) => boolean) {
  vi.mocked(fn).mockImplementationOnce(() => {
    speech.speaking = true;
    return true;
  });
}

describe('usePlayerState waits for speech to finish', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    speech.speaking = false;
    speech.preparing = false;
    speech.listeners.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps reading phase until the exercise description is fully spoken', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    holdSpeech(voice.speakExercise);
    act(() => {
      result.current.actions.start();
    });
    expect(result.current.state.phase).toBe('reading');

    seconds(4);
    tick(10);
    seconds(5);
    expect(result.current.state.phase).toBe('reading');
    expect(voice.speakCountdown).not.toHaveBeenCalled();

    act(() => finishSpeech());
    tick(10);
    expect(result.current.state.phase).toBe('countdown');
    expect(voice.speakCountdown).toHaveBeenCalledWith(3);
  });

  it('does not count reading time while the voice is still preparing the description', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    holdSpeech(voice.speakExercise);
    speech.preparing = true;
    act(() => {
      result.current.actions.start();
    });
    const full = result.current.state.readingSecondsLeft;

    seconds(3);
    expect(result.current.state.readingSecondsLeft).toBe(full);

    // Голос зазвучал, теперь время чтения идёт
    speech.preparing = false;
    seconds(1);
    expect(result.current.state.readingSecondsLeft).toBe(full - 1);
  });

  it('stops waiting for a preparing voice after the safety timeout', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    speech.preparing = true;
    act(() => {
      result.current.actions.start();
    });
    const full = result.current.state.readingSecondsLeft;
    seconds(MAX_SPEECH_WAIT_MS / 1000 + 1);
    expect(result.current.state.readingSecondsLeft).toBeLessThan(full);
  });

  it('asks the voice to prepare the next exercise announcement in advance', () => {
    const two: Workout = { ...workout, exercises: [workout.exercises[0], { ...workout.exercises[0], title: 'Выпады' }] };
    const { result } = renderHook(() => usePlayerState(two));
    act(() => {
      result.current.actions.start();
    });
    expect(voice.prepareExercise).toHaveBeenCalledWith(two.exercises[1]);
    // Текущее упражнение встаёт в очередь раньше следующего
    expect(vi.mocked(voice.speakExercise).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(voice.prepareExercise).mock.invocationCallOrder[0],
    );
  });

  it('does not advance the 3-2-1 countdown while the previous number is still spoken', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    act(() => result.current.actions.start());
    seconds(4);
    tick(10);
    expect(result.current.state.phase).toBe('countdown');
    expect(result.current.state.countdownSecondsLeft).toBe(3);

    speech.speaking = true; // "Три" still playing
    seconds(2);
    expect(result.current.state.countdownSecondsLeft).toBe(3);
    expect(voice.speakCountdown).not.toHaveBeenCalledWith(2);

    act(() => finishSpeech());
    expect(result.current.state.countdownSecondsLeft).toBe(2);
    expect(voice.speakCountdown).toHaveBeenCalledWith(2);

    // Timer resumes normally afterwards
    tick(1000);
    expect(result.current.state.countdownSecondsLeft).toBe(1);
  });

  it('does not wait on fast tempo phases (under the threshold)', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    act(() => result.current.actions.start());
    seconds(4);
    tick(10);
    seconds(3);
    tick(10);
    expect(result.current.state.tempoPhase).toBe('to');

    speech.speaking = true; // speech never ends during fast phases
    seconds(2);
    tick(400);
    expect(result.current.state.tempoPhase).toBe('hold');
    seconds(1);
    tick(400);
    expect(result.current.state.tempoPhase).toBe('from');
  });

  it('waits for speech before leaving a long tempo phase', () => {
    const slow: Workout = {
      id: 'slow',
      title: 'Slow',
      exercises: [
        { title: 'Планка', repeatCount: 1, setCount: 1, restSeconds: 0, tempo: { to: 0, hold: 3, from: 1 } },
      ],
    };
    const { result } = renderHook(() => usePlayerState(slow));
    act(() => result.current.actions.start());
    tick(300);
    tick(10);
    expect(result.current.state.tempoPhase).toBe('hold');

    speech.speaking = true;
    seconds(3);
    tick(400);
    expect(result.current.state.tempoPhase).toBe('hold');

    act(() => finishSpeech());
    tick(400);
    expect(result.current.state.tempoPhase).toBe('from');
  });

  it('starts the first rep only after the exercise title is spoken (no description)', () => {
    const titled: Workout = {
      id: 't',
      title: 'T',
      exercises: [{ title: 'Отжимания', repeatCount: 3, setCount: 1, restSeconds: 0 }],
    };
    const { result } = renderHook(() => usePlayerState(titled));
    holdSpeech(voice.speakExercise);
    act(() => {
      result.current.actions.start();
    });
    seconds(3);
    expect(voice.speakRepCount).not.toHaveBeenCalled();
    expect(result.current.state.repIndex).toBe(0);

    act(() => finishSpeech());
    expect(voice.speakRepCount).toHaveBeenCalledWith(1);
  });

  it('waits for "set complete" before starting the next set when there is no rest', () => {
    const noRest: Workout = {
      id: 'nr',
      title: 'NR',
      exercises: [{ title: 'Прыжки', repeatCount: 1, setCount: 2, restSeconds: 0 }],
    };
    const { result } = renderHook(() => usePlayerState(noRest));
    act(() => result.current.actions.start());
    tick(300);
    expect(voice.speakRepCount).toHaveBeenCalledTimes(1);

    // rep 'to' (1s) + 'from' (1s) -> set complete
    holdSpeech(voice.speakSetComplete);
    seconds(1);
    tick(400);
    tick(10);
    seconds(1);
    tick(400);
    tick(10);
    expect(voice.speakSetComplete).toHaveBeenCalledTimes(1);

    seconds(3);
    expect(voice.speakRepCount).toHaveBeenCalledTimes(1);
    expect(result.current.state.setIndex).toBe(0);

    act(() => finishSpeech());
    tick(10);
    expect(result.current.state.setIndex).toBe(1);
    expect(voice.speakRepCount).toHaveBeenCalledTimes(2);
  });

  it('skip interrupts a speech wait and does not fire the stale continuation', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    holdSpeech(voice.speakExercise);
    act(() => {
      result.current.actions.start();
    });
    seconds(5);
    expect(result.current.state.phase).toBe('reading');

    act(() => result.current.actions.skip());
    expect(result.current.state.phase).toBe('exercise');
    expect(result.current.state.tempoPhase).toBe('to');

    // A late speech-end must not restart the countdown phase
    act(() => finishSpeech());
    tick(10);
    expect(result.current.state.phase).toBe('exercise');
  });

  it('gives up waiting after a safety timeout if speech never ends', () => {
    const { result } = renderHook(() => usePlayerState(workout));
    holdSpeech(voice.speakExercise);
    act(() => {
      result.current.actions.start();
    });
    seconds(4);
    tick(MAX_SPEECH_WAIT_MS);
    tick(10);
    expect(result.current.state.phase).toBe('countdown');
  });
});

describe('usePlayerState announces progress', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    speech.speaking = false;
    speech.preparing = false;
    speech.listeners.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const hold = (seconds: number): Workout => ({
    id: 'h',
    title: 'H',
    exercises: [
      { title: 'Планка', repeatCount: 1, setCount: 1, restSeconds: 0, tempo: { to: 0, hold: seconds, from: 0 } },
    ],
  });

  it('says halfway, ten seconds left and 3-2-1 during a long hold', () => {
    const { result } = renderHook(() => usePlayerState(hold(30)));
    act(() => result.current.actions.start());
    tick(300);
    tick(10);
    expect(result.current.state.tempoSecondsLeft).toBe(30);

    seconds(14);
    expect(voice.speakTimeNote).not.toHaveBeenCalled();
    seconds(1);
    expect(result.current.state.tempoSecondsLeft).toBe(15);
    expect(voice.speakTimeNote).toHaveBeenCalledWith('half');

    seconds(5);
    expect(voice.speakTimeNote).toHaveBeenLastCalledWith('tenLeft');
    expect(voice.speakTimeNote).toHaveBeenCalledTimes(2);

    seconds(7);
    expect(voice.speakCountdown).toHaveBeenLastCalledWith(3);
    seconds(2);
    expect(voice.speakCountdown).toHaveBeenLastCalledWith(1);
  });

  it('keeps short holds quiet', () => {
    const { result } = renderHook(() => usePlayerState(hold(9)));
    act(() => result.current.actions.start());
    tick(300);
    seconds(9);
    expect(voice.speakTimeNote).not.toHaveBeenCalled();
    expect(voice.speakCountdown).not.toHaveBeenCalled();
  });

  it('warns ten seconds before the end of a long rest', () => {
    const rest: Workout = {
      id: 'r',
      title: 'R',
      exercises: [{ title: 'Прыжки', repeatCount: 1, setCount: 2, restSeconds: 20 }],
    };
    const { result } = renderHook(() => usePlayerState(rest));
    act(() => result.current.actions.start());
    tick(300);
    seconds(1);
    tick(400);
    tick(10);
    seconds(1);
    tick(400);
    tick(10);
    expect(result.current.state.phase).toBe('rest');

    seconds(10);
    expect(result.current.state.restSecondsLeft).toBe(10);
    expect(voice.speakTimeNote).toHaveBeenCalledWith('tenLeft');
  });

  it('adds halfway and last-rep notes to rep counts', () => {
    const reps: Workout = {
      id: 'n',
      title: 'N',
      exercises: [{ title: 'Прыжки', repeatCount: 10, setCount: 1, restSeconds: 0 }],
    };
    const { result } = renderHook(() => usePlayerState(reps));
    act(() => result.current.actions.start());
    for (let i = 0; i < 300; i++) tick(100);

    expect(voice.speakRepCount).toHaveBeenCalledWith(5);
    expect(voice.speakRepCount).toHaveBeenCalledWith(6, 'Половина');
    expect(voice.speakRepCount).toHaveBeenCalledWith(10, 'Последнее');
  });

  it('lets a progress note finish even in a fast tempo phase', () => {
    const fast: Workout = {
      id: 'f',
      title: 'F',
      exercises: [
        { title: 'Мост', repeatCount: 1, setCount: 2, restSeconds: 0, tempo: { to: 1, hold: 0, from: 1 } },
      ],
    };
    const { result } = renderHook(() => usePlayerState(fast));
    act(() => result.current.actions.start());
    tick(300);
    seconds(1);
    tick(400);
    tick(10);
    seconds(1);
    tick(400);
    tick(10);
    expect(result.current.state.setIndex).toBe(1);
    expect(voice.speakTempoPhase).toHaveBeenLastCalledWith('to', false, 'Последний подход');

    speech.speaking = true;
    seconds(1);
    tick(400);
    expect(result.current.state.tempoPhase).toBe('to');

    act(() => finishSpeech());
    tick(400);
    tick(10);
    expect(result.current.state.tempoPhase).toBe('from');
  });
});
