/**
 * Исправление ударений для Piper.
 *
 * Piper получает фонемы от espeak-ng, а у espeak маленький русский словарь:
 * он путает ударения («корпУса», «глАза») и не знает, где в тексте пропущена «ё».
 * Пометки в тексте (U+0301, «+») espeak игнорирует, поэтому правим уже готовые
 * фонемы: находим слово из словаря, переносим знак ˈ на нужную гласную и заново
 * редуцируем безударные гласные по тем же правилам, что использует espeak.
 */

export interface StressEntry {
  /** Слово в нижнем регистре, с «ё» где она есть. */
  word: string;
  /** Номер ударной гласной в слове, с нуля. */
  vowelIndex: number;
}

export type StressDictionary = ReadonlyMap<string, StressEntry>;

const ORTH_VOWELS = 'аеёиоуыэюя';
const IPA_VOWELS = new Set([...'aɑoɵeɛiɪyɨuʊəʌæɐᵻ']);
const PRIMARY = 'ˈ';
const SECONDARY = 'ˌ';
const SOFT_MARKERS = new Set(['ʲ', 'j', 'ɕ', 'ʑ']);
// Всё, что espeak ставит между словами. Кавычка " встречается внутри слов, её не трогаем.
const WORD_BREAKS = new Set([' ', ',', '.', '!', '?', ';', ':', '(', ')', '…', '—', '–']);

const BOS = '^';
const EOS = '$';
const PAD = '_';
const BOS_ID = 1;
const EOS_ID = 2;

export function normalizeKey(word: string): string {
  return word.toLowerCase().replace(/ё/g, 'е');
}

function orthVowels(word: string): string[] {
  return [...word].filter((c) => ORTH_VOWELS.includes(c));
}

export function parseStressEntry(entry: string): StressEntry {
  const lower = entry.toLowerCase();
  const plusCount = (lower.match(/\+/g) ?? []).length;
  if (plusCount > 1) throw new Error(`Несколько ударений в «${entry}»`);

  const word = lower.replace('+', '');
  const letters = [...lower];
  let vowelIndex = -1;

  if (plusCount === 1) {
    const plusAt = letters.indexOf('+');
    const next = letters[plusAt + 1];
    if (!next || !ORTH_VOWELS.includes(next)) {
      throw new Error(`После «+» должна идти гласная: «${entry}»`);
    }
    vowelIndex = orthVowels(letters.slice(0, plusAt).join('')).length;
  } else {
    const vowels = orthVowels(word);
    vowelIndex = vowels.indexOf('ё');
    if (vowelIndex < 0) throw new Error(`Нет ударения в «${entry}»`);
  }

  return { word, vowelIndex };
}

export function buildStressDictionary(entries: readonly string[]): Map<string, StressEntry> {
  const dict = new Map<string, StressEntry>();
  for (const entry of entries) {
    const parsed = parseStressEntry(entry);
    const key = normalizeKey(parsed.word);
    if (dict.has(key)) throw new Error(`Слово «${key}» в словаре ударений дважды`);
    dict.set(key, parsed);
  }
  return dict;
}

/** Слова так, как их режет espeak: через дефис и числа остаются одним словом. */
export function tokenizeWords(text: string): string[] {
  return (text.match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu) ?? []).map((w) => w.toLowerCase());
}

function isVowel(p: string): boolean {
  return IPA_VOWELS.has(p);
}

function stressedSymbol(letter: string, soft: boolean, original: string): string {
  switch (letter) {
    case 'а':
    case 'я':
      return 'ɑ';
    case 'о':
      return 'o';
    case 'ё':
      return soft ? 'ɵ' : 'o';
    case 'е':
      return soft ? 'e' : 'ɛ';
    case 'э':
      return 'ɛ';
    case 'и':
      return original === 'y' ? 'y' : 'i';
    case 'ы':
      return 'y';
    case 'у':
    case 'ю':
      return 'u';
    default:
      return original;
  }
}

function unstressedSymbol(
  letter: string,
  soft: boolean,
  original: string,
  opts: { pretonic: boolean; initial: boolean; final: boolean },
): string {
  switch (letter) {
    case 'о':
      return 'ʌ';
    case 'а':
      return opts.pretonic || opts.initial || opts.final ? 'a' : 'ʌ';
    case 'я':
      return opts.pretonic || opts.final ? 'a' : 'ʌ';
    case 'е':
    case 'ё':
      if (!soft) return 'y';
      return opts.final ? 'ɪ' : 'i';
    case 'и':
      return opts.final ? 'ɪ' : original === 'y' ? 'y' : 'i';
    default:
      return original;
  }
}

/**
 * Переставляет ударение в фонемах одного слова.
 * Возвращает null, если менять нечего или слово не удалось сопоставить.
 */
export function restressWord(
  phonemes: readonly string[],
  textWord: string,
  entry: StressEntry,
): string[] | null {
  const letters = orthVowels(entry.word);
  const textLetters = orthVowels(textWord.toLowerCase());
  const vowelPositions: number[] = [];
  let currentStress = -1;
  let pendingStress = false;

  phonemes.forEach((p, i) => {
    if (p === PRIMARY) pendingStress = true;
    if (isVowel(p)) {
      if (pendingStress && currentStress < 0) currentStress = vowelPositions.length;
      pendingStress = false;
      vowelPositions.push(i);
    }
  });

  if (vowelPositions.length !== letters.length || textLetters.length !== letters.length) {
    return null;
  }

  const target = entry.vowelIndex;
  const letterChanged = textLetters[target] !== letters[target];
  if (currentStress === target && !letterChanged) return null;

  const result: string[] = [];
  let vowelNo = 0;
  let prev: string | undefined;

  phonemes.forEach((p, i) => {
    if (p === PRIMARY || p === SECONDARY) return;
    if (!isVowel(p)) {
      result.push(p);
      prev = p;
      return;
    }

    const k = vowelNo++;
    const letter = letters[k];
    const soft = prev !== undefined && SOFT_MARKERS.has(prev);
    const initial = prev === undefined;
    const final = i === phonemes.length - 1;

    if (k === target) {
      result.push(PRIMARY, stressedSymbol(letter, soft, p));
    } else if ('аояеё'.includes(letter) || k === currentStress) {
      result.push(
        unstressedSymbol(letter, soft, p, { pretonic: k === target - 1, initial, final }),
      );
    } else {
      result.push(p);
    }
    prev = p;
  });

  return result;
}

interface PhonemeWord {
  sentence: number;
  start: number;
  end: number;
  vowels: number;
}

function splitPhonemeWords(sentences: readonly (readonly string[])[]): PhonemeWord[] {
  const words: PhonemeWord[] = [];
  sentences.forEach((sentence, s) => {
    let start = -1;
    const flush = (end: number) => {
      if (start >= 0) {
        const vowels = sentence.slice(start, end).filter(isVowel).length;
        words.push({ sentence: s, start, end, vowels });
      }
      start = -1;
    };
    sentence.forEach((p, i) => {
      if (WORD_BREAKS.has(p)) flush(i);
      else if (start < 0) start = i;
    });
    flush(sentence.length);
  });
  return words;
}

/** Слово текста подходит к слову фонем, если совпадает число гласных. Латиница и цифры подходят всегда. */
function compatible(textWord: string, phonemeWord: PhonemeWord): boolean {
  if (!/^[а-яё-]+$/.test(textWord)) return true;
  return orthVowels(textWord).length === phonemeWord.vowels;
}

/**
 * Сопоставляет слова текста со словами фонем и правит ударения по словарю.
 * Сопоставление идёт слева и справа, пока совпадает число гласных, поэтому
 * одно непредсказуемое место (сокращение, латиница) не ломает остальную фразу.
 */
export function applyStressDictionary(
  text: string,
  sentences: string[][],
  dict: StressDictionary,
): string[][] {
  const textWords = tokenizeWords(text);
  const phonemeWords = splitPhonemeWords(sentences);
  const pairs = new Map<number, string>();

  for (let i = 0; i < Math.min(textWords.length, phonemeWords.length); i++) {
    if (!compatible(textWords[i], phonemeWords[i])) break;
    pairs.set(i, textWords[i]);
  }
  for (let t = textWords.length - 1, p = phonemeWords.length - 1; t >= 0 && p >= 0; t--, p--) {
    if (!compatible(textWords[t], phonemeWords[p])) break;
    if (!pairs.has(p)) pairs.set(p, textWords[t]);
  }

  // Правим с конца, чтобы смещение длины не сбивало позиции следующих слов.
  const edits: { word: PhonemeWord; replacement: string[] }[] = [];
  for (const [index, textWord] of pairs) {
    const entry = dict.get(normalizeKey(textWord));
    if (!entry) continue;
    const word = phonemeWords[index];
    const replacement = restressWord(
      sentences[word.sentence].slice(word.start, word.end),
      textWord,
      entry,
    );
    if (replacement) edits.push({ word, replacement });
  }
  if (edits.length === 0) return sentences;

  const result = sentences.map((s) => [...s]);
  edits
    .sort((a, b) => b.word.sentence - a.word.sentence || b.word.start - a.word.start)
    .forEach(({ word, replacement }) => {
      result[word.sentence].splice(word.start, word.end - word.start, ...replacement);
    });
  return result;
}

/**
 * Делит плоский список фонем piper_phonemize на предложения.
 * Каждое предложение в phoneme_ids выглядит как ^ _ (p _)* $.
 */
export function splitSentences(
  phonemes: readonly string[],
  phonemeIds: readonly number[],
): string[][] | null {
  const sentences: string[][] = [];
  let offset = 0;
  let start = -1;

  for (let i = 0; i < phonemeIds.length; i++) {
    if (phonemeIds[i] === BOS_ID && start < 0) start = i;
    else if (phonemeIds[i] === EOS_ID && start >= 0) {
      const count = (i - start - 2) / 2;
      if (!Number.isInteger(count) || count < 0) return null;
      sentences.push(phonemes.slice(offset, offset + count));
      offset += count;
      start = -1;
    }
  }

  return offset === phonemes.length ? sentences : null;
}

export function phonemesToIds(
  sentences: readonly (readonly string[])[],
  idMap: Readonly<Record<string, readonly number[]>>,
): number[] {
  const ids: number[] = [];
  const pad = idMap[PAD] ?? [];
  for (const sentence of sentences) {
    ids.push(...(idMap[BOS] ?? []), ...pad);
    for (const p of sentence) {
      const id = idMap[p];
      if (id) ids.push(...id, ...pad);
    }
    ids.push(...(idMap[EOS] ?? []));
  }
  return ids;
}
