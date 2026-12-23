import { describe, it, expect } from 'vitest';
import { matchesSearch, uniqueName, zipName } from '../../../../src/extension/bulk/selection';
import { bulkPlatformFor } from '../../../../src/shared/bulk';

describe('matchesSearch', () => {
  it('ignores case, accents and word order', () => {
    expect(matchesSearch('Viaje a Japón en otoño', 'OTONO japon')).toBe(true);
  });

  it('needs every word', () => {
    expect(matchesSearch('Viaje a Japón', 'japon receta')).toBe(false);
  });

  it('matches everything while the search is empty', () => {
    expect(matchesSearch('Anything', '  ')).toBe(true);
  });
});

describe('uniqueName', () => {
  it('numbers repeated names before the extension, ignoring case', () => {
    const taken = new Set<string>();
    expect(['Soup.pdf', 'soup.pdf', 'Soup.pdf'].map((name) => uniqueName(name, taken))).toEqual([
      'Soup.pdf',
      'soup (2).pdf',
      'Soup (3).pdf',
    ]);
  });
});

describe('zipName', () => {
  const now = new Date(2026, 11, 3, 9, 5);

  it('always adds the date and time', () => {
    expect(zipName('Trip Japan', 'ChatGPT chats', now)).toBe('Trip Japan_2026-12-03_09-05.zip');
  });

  it('drops characters a file name cannot hold', () => {
    expect(zipName('..Trip: Japan / 2027 ', '', now)).toBe('Trip Japan 2027_2026-12-03_09-05.zip');
  });

  it('uses the default name when nothing usable was typed', () => {
    expect(zipName(' / ', 'ChatGPT chats', now)).toBe('ChatGPT chats_2026-12-03_09-05.zip');
  });
});

describe('bulkPlatformFor', () => {
  it.each([
    ['https://chatgpt.com/c/1', 'chatgpt'],
    ['https://gemini.google.com/app', 'gemini'],
    ['https://claude.ai/new', 'claude'],
    ['https://grok.com/', 'grok'],
    ['https://example.com/chat/abc', null],
    ['https://chatgpt.com.example.org/', null],
    ['not a url', null],
    [undefined, null],
  ])('%s -> %s', (url, platform) => {
    expect(bulkPlatformFor(url)).toBe(platform);
  });
});
