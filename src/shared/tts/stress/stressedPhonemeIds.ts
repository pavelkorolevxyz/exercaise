import { applyStressDictionary, phonemesToIds, splitSentences } from './russianStress';
import { STRESS_DICTIONARY } from './stressDictionary';

/** Вывод piper_phonemize для одного текста. */
export interface PhonemizeResult {
  phonemes: string[];
  phoneme_ids: number[];
}

/**
 * Те же id, что Piper подал бы в нейросеть, но с ударениями из словаря.
 * Если что-то не сходится, возвращает исходные id без изменений.
 */
export function stressedPhonemeIds(
  text: string,
  result: PhonemizeResult,
  idMap: Readonly<Record<string, readonly number[]>>,
  dict = STRESS_DICTIONARY,
): number[] {
  const sentences = splitSentences(result.phonemes, result.phoneme_ids);
  if (!sentences) return result.phoneme_ids;
  const fixed = applyStressDictionary(text, sentences, dict);
  return fixed === sentences ? result.phoneme_ids : phonemesToIds(fixed, idMap);
}
