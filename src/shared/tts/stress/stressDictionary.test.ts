import { describe, it, expect } from 'vitest';
import { STRESS_ENTRIES, STRESS_DICTIONARY } from './stressDictionary';
import { parseStressEntry } from './russianStress';

describe('STRESS_DICTIONARY', () => {
  it('parses every entry', () => {
    for (const entry of STRESS_ENTRIES) {
      expect(() => parseStressEntry(entry), entry).not.toThrow();
    }
    expect(STRESS_DICTIONARY.size).toBe(STRESS_ENTRIES.length);
  });

  it('does not hijack common words that share spelling with an entry', () => {
    // «уже» ≠ «у́же», «чем» ≠ «чём», «все» ≠ «всё»
    for (const word of ['уже', 'чем', 'все', 'ведра']) {
      expect(STRESS_DICTIONARY.has(word), word).toBe(false);
    }
  });

  it('covers known espeak mistakes', () => {
    expect(STRESS_DICTIONARY.get('корпуса')?.vowelIndex).toBe(0);
    expect(STRESS_DICTIONARY.get('ягодицы')?.vowelIndex).toBe(0);
    expect(STRESS_DICTIONARY.get('вперед')?.word).toBe('вперёд');
    expect(STRESS_DICTIONARY.get('тяжелый')?.word).toBe('тяжёлый');
  });
});
