import { describe, it, expect } from 'vitest';
import { stripTracking } from '../../../../src/core/utils/clean-url';

describe('stripTracking', () => {
  it.each([
    ['https://example.com/?utm_source=chatgpt.com', 'https://example.com/'],
    [
      'https://example.com/a?id=3&utm_source=chatgpt.com&utm_medium=x',
      'https://example.com/a?id=3',
    ],
    ['https://example.com/a?utm_source=x#top', 'https://example.com/a#top'],
    ['https://example.com/a?id=3', 'https://example.com/a?id=3'],
    ['not a url ?utm_source=x', 'not a url ?utm_source=x'],
  ])('%s -> %s', (input, expected) => {
    expect(stripTracking(input)).toBe(expected);
  });
});
