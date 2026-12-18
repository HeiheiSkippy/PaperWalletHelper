import en from './en';
import ko from './ko';
import type { Dict, Language } from './types';
export type { Language } from './types';

// alt names each language in the other one, for a reader who knows only that.
export const LANGUAGES: { code: Language; label: string; alt: string }[] = [
  { code: 'ko', label: '한국어', alt: 'Korean' },
  { code: 'en', label: 'English', alt: '영어' },
];

const dicts: Record<Language, Dict> = { ko, en };

// Korean particle after a number: 과 follows a final consonant (일, 삼, 육, 칠, 팔, 십, 영), 와 a vowel.
export function gwaAfter(n: number): string {
  return [0, 1, 3, 6, 7, 8].includes(n % 10) ? '과' : '와';
}

// 은 follows a final consonant, 는 a vowel.
export function eunAfter(n: number): string {
  return gwaAfter(n) === '과' ? '은' : '는';
}

// Android breaks Korean lines inside a word. A word joiner between two Hangul
// letters, or a number and its letter (10모), keeps each word whole.
export const keep = (text: string) => text.replace(/([0-9\uAC00-\uD7A3])(?=[\uAC00-\uD7A3])/g, '$1\u2060');

export function t(lang: Language, key: string, params?: Record<string, string>): string {
  let text = dicts[lang][key] ?? ko[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(value);
    }
  }
  return text;
}
