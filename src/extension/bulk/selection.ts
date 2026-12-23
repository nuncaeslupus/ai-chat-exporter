/** The several-chats page's rules, apart from the page so they can be tested. */

import type { ChatListItem } from '../../shared/bulk';

export interface Chat extends ChatListItem {
  exportedBefore: boolean;
}

/** Case and accents never decide whether a title matches. */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Every word of the query has to be in the title, in any order. */
export function matchesSearch(title: string, query: string): boolean {
  const haystack = fold(title);
  return fold(query)
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

/** Two chats may share a title: `a.pdf`, `a (2).pdf`. Case-blind, as Windows is. */
export function uniqueName(filename: string, taken: Set<string>): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : '';
  let name = filename;
  for (let copy = 2; taken.has(name.toLowerCase()); copy += 1) {
    name = `${stem} (${copy})${extension}`;
  }
  taken.add(name.toLowerCase());
  return name;
}

/** `_2026-12-23_16-48.zip` — the part of the ZIP name the user cannot remove. */
export function zipSuffix(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-');
  return `_${date}_${two(now.getHours())}-${two(now.getMinutes())}.zip`;
}

export function zipName(typed: string, fallback: string, now: Date): string {
  const clean = (text: string): string =>
    text
      // eslint-disable-next-line no-control-regex -- control characters are what must go
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[ .]+|[ .]+$/g, '');
  return (clean(typed) || clean(fallback) || 'chats') + zipSuffix(now);
}
