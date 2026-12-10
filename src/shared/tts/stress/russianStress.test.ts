import { describe, it, expect } from 'vitest';
import {
  parseStressEntry,
  buildStressDictionary,
  tokenizeWords,
  restressWord,
  applyStressDictionary,
  splitSentences,
  phonemesToIds,
} from './russianStress';

// Фонемы ниже взяты из настоящего вывода piper_phonemize (espeak-ng, голос ru).
const ph = (s: string) => [...s];

describe('parseStressEntry', () => {
  it('reads stress from "+" before the vowel', () => {
    expect(parseStressEntry('к+орпуса')).toEqual({ word: 'корпуса', vowelIndex: 0 });
    expect(parseStressEntry('глаз+а')).toEqual({ word: 'глаза', vowelIndex: 1 });
  });

  it('treats ё as stressed when there is no "+"', () => {
    expect(parseStressEntry('звёзды')).toEqual({ word: 'звёзды', vowelIndex: 0 });
  });

  it('rejects entries without a stress mark or with several', () => {
    expect(() => parseStressEntry('корпуса')).toThrow();
    expect(() => parseStressEntry('к+орп+уса')).toThrow();
    expect(() => parseStressEntry('кор+пуса')).toThrow();
  });
});

describe('buildStressDictionary', () => {
  it('keys words in lower case with ё folded to е', () => {
    const dict = buildStressDictionary(['звёзды', 'к+орпуса']);
    expect(dict.get('звезды')).toEqual({ word: 'звёзды', vowelIndex: 0 });
    expect(dict.get('корпуса')).toEqual({ word: 'корпуса', vowelIndex: 0 });
  });

  it('throws on two entries for the same key', () => {
    expect(() => buildStressDictionary(['бок+а', 'б+ока'])).toThrow(/бока/);
  });
});

describe('tokenizeWords', () => {
  it('keeps hyphenated words and numbers whole, like espeak does', () => {
    expect(tokenizeWords('По-турецки, 21 раз — из-за спины!')).toEqual([
      'по-турецки',
      '21',
      'раз',
      'из-за',
      'спины',
    ]);
  });
});

describe('restressWord', () => {
  it('moves stress to the first syllable of "корпуса"', () => {
    expect(restressWord(ph('kʌrpˈusa'), 'корпуса', { word: 'корпуса', vowelIndex: 0 })).toEqual(
      ph('kˈorpusa'),
    );
  });

  it('moves stress to the ending of "глаза"', () => {
    expect(restressWord(ph('ɡɭˈɑza'), 'глаза', { word: 'глаза', vowelIndex: 1 })).toEqual(
      ph('ɡɭazˈɑ'),
    );
  });

  it('turns е into ё when the text omits it', () => {
    expect(restressWord(ph('zvʲˈezdy'), 'звезды', { word: 'звёзды', vowelIndex: 0 })).toEqual(
      ph('zvʲˈɵzdy'),
    );
  });

  it('uses o for ё after a hard consonant', () => {
    expect(restressWord(ph('tʲaʒˈɛɭyj'), 'тяжелый', { word: 'тяжёлый', vowelIndex: 1 })).toEqual(
      ph('tʲaʒˈoɭyj'),
    );
  });

  it('re-reduces the vowels around the new stress', () => {
    expect(
      restressWord(ph('raskˈɑtʃʲivʌjtʲisʲ'), 'раскачивайтесь', {
        word: 'раскачивайтесь',
        vowelIndex: 2,
      }),
    ).toEqual(ph('rʌskatʃʲˈivʌjtʲisʲ'));
  });

  it('replaces secondary stress with primary', () => {
    expect(restressWord(ph('bˌudʲit'), 'будет', { word: 'будет', vowelIndex: 0 })).toEqual(
      ph('bˈudʲit'),
    );
  });

  it('returns null when espeak already stresses the right vowel', () => {
    expect(
      restressWord(ph('ˈjaɡʌdʲitsy'), 'ягодице', { word: 'ягодице', vowelIndex: 0 }),
    ).toBeNull();
  });

  it('returns null when vowel counts differ', () => {
    expect(restressWord(ph('kʌrpˈus'), 'корпуса', { word: 'корпуса', vowelIndex: 0 })).toBeNull();
  });
});

describe('splitSentences', () => {
  it('splits flat phonemes by sentence using BOS/EOS ids', () => {
    const phonemes = ph('ab.cd');
    const ids = [1, 0, 10, 0, 11, 0, 12, 0, 2, 1, 0, 13, 0, 14, 0, 2];
    expect(splitSentences(phonemes, ids)).toEqual([ph('ab.'), ph('cd')]);
  });

  it('returns null when ids do not match the phoneme count', () => {
    expect(splitSentences(ph('abc'), [1, 0, 10, 0, 2])).toBeNull();
  });
});

describe('phonemesToIds', () => {
  it('builds piper ids: ^ _ (p _)* $ per sentence', () => {
    const map = { '^': [1], _: [0], $: [2], a: [10], b: [11], 'ˈ': [120] };
    expect(phonemesToIds([ph('aˈb'), ph('b')], map)).toEqual([
      1, 0, 10, 0, 120, 0, 11, 0, 2, 1, 0, 11, 0, 2,
    ]);
  });

  it('skips phonemes missing from the map', () => {
    const map = { '^': [1], _: [0], $: [2], a: [10] };
    expect(phonemesToIds([ph('aq')], map)).toEqual([1, 0, 10, 0, 2]);
  });
});

describe('applyStressDictionary', () => {
  const dict = buildStressDictionary(['к+орпуса', 'глаз+а', 'звёзды', 'б+удет']);

  it('fixes dictionary words across sentences and leaves the rest alone', () => {
    const text = 'Напрягите мышцы корпуса, закройте глаза. Звезды будет видно!';
    const sentences = [
      ph('nʌprʲaɡʲˈitʲi mˈyʃtsy kʌrpˈusa, zakrˈojtʲi ɡɭˈɑza.'),
      ph('zvʲˈezdy bˌudʲit vʲˈidnʌ!'),
    ];
    expect(applyStressDictionary(text, sentences, dict)).toEqual([
      ph('nʌprʲaɡʲˈitʲi mˈyʃtsy kˈorpusa, zakrˈojtʲi ɡɭazˈɑ.'),
      ph('zvʲˈɵzdy bˈudʲit vʲˈidnʌ!'),
    ]);
  });

  it('still fixes words after the point where alignment breaks', () => {
    // «AB» espeak читает как два слова, поэтому слева направо выравнивание ломается,
    // а справа налево «глаза» всё равно находится.
    const sentences = [ph('ˈeɪ bˈi ɡɭˈɑza')];
    expect(applyStressDictionary('AB глаза', sentences, dict)).toEqual([ph('ˈeɪ bˈi ɡɭazˈɑ')]);
  });

  it('returns sentences unchanged when nothing matches', () => {
    const sentences = [ph('mˈyʃtsy')];
    expect(applyStressDictionary('мышцы', sentences, dict)).toBe(sentences);
  });
});
