import { useSyncExternalStore } from 'react';
import { piperEngine } from './PiperEngine';
import type { VoiceEngineSnapshot } from './types';

export function useVoiceEngine(): VoiceEngineSnapshot {
  return useSyncExternalStore(piperEngine.subscribe, piperEngine.getSnapshot);
}
