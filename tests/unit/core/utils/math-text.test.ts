import { describe, it, expect } from 'vitest';
import { mathToParts, mathToText } from '../../../../src/core/utils/math-text';

describe('mathToParts', () => {
  it('splits scripts from the base text', () => {
    expect(mathToParts('$x_i^2$')).toEqual([
      { text: 'x', pos: 'base' },
      { text: 'i', pos: 'sub' },
      { text: '2', pos: 'sup' },
    ]);
  });

  it.each([
    ['$$\\alpha + \\beta \\leq \\infty$$', 'α + β ≤ ∞'],
    ['\\frac{a+b}{2}', '(a+b)/2'],
    ['\\sqrt{x}', '√x'],
    ['\\text{speed} = \\frac{d}{t}', 'speed = d/t'],
    ['\\left( x \\right)', '( x )'],
  ])('%s reads as %s', (latex, text) => {
    expect(
      mathToParts(latex)
        .map((p) => p.text)
        .join('')
    ).toBe(text);
  });
});

describe('mathToText (PDF: limited font)', () => {
  it('uses ¹²³ where it can and ^x elsewhere', () => {
    expect(mathToText('$E = mc^2$')).toBe('E = mc²');
    expect(mathToText('$2^{10}$')).toBe('2^10');
  });

  it('falls back to ASCII for symbols the font lacks', () => {
    const latinOnly = (c: string) => c.charCodeAt(0) < 256;
    expect(mathToText('$a \\leq b$', latinOnly)).toBe('a <= b');
  });
});
