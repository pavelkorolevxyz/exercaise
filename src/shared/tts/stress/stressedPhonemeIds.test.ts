import { describe, it, expect } from 'vitest';
import { stressedPhonemeIds } from './stressedPhonemeIds';

// Настоящий вывод piper_phonemize для «глаза» и кусок phoneme_id_map голоса ru_RU-irina-medium.
const ID_MAP = { _: [0], '^': [1], $: [2], a: [14], z: [38], ɡ: [66], ɭ: [77], ɑ: [51], ˈ: [120] };
const GLAZA = {
  phonemes: ['ɡ', 'ɭ', 'ˈ', 'ɑ', 'z', 'a'],
  phoneme_ids: [1, 0, 66, 0, 77, 0, 120, 0, 51, 0, 38, 0, 14, 0, 2],
};

describe('stressedPhonemeIds', () => {
  it('moves stress to the ending of «глаза»', () => {
    expect(stressedPhonemeIds('глаза', GLAZA, ID_MAP)).toEqual([
      1, 0, 66, 0, 77, 0, 14, 0, 38, 0, 120, 0, 51, 0, 2,
    ]);
  });

  it('returns the original ids when no word needs fixing', () => {
    expect(stressedPhonemeIds('глаза', GLAZA, ID_MAP, new Map())).toBe(GLAZA.phoneme_ids);
  });

  it('returns the original ids when phonemes and ids disagree', () => {
    const broken = { phonemes: GLAZA.phonemes, phoneme_ids: [1, 0, 66, 0, 2] };
    expect(stressedPhonemeIds('глаза', broken, ID_MAP)).toBe(broken.phoneme_ids);
  });
});
