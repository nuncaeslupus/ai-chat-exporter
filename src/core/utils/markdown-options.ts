/**
 * Shared `marked` configuration for every markdown renderer.
 *
 * GFM's default strikethrough rule accepts a SINGLE `~` as a delimiter, so
 * prose that uses `~` to mean "approximately" (e.g. "~64 days") gets parsed
 * as `<del>` and the tilde characters are silently deleted — corrupting text
 * the source page rendered literally. Disabling `gfm` entirely would also
 * lose tables, autolinks and task lists, so instead this overrides just the
 * `del` tokenizer to require **two** tildes, matching GitHub's own behavior
 * for `~~strikethrough~~` while leaving a lone `~` alone.
 */
import type { Marked, TokenizerAndRendererExtension } from 'marked';
import { escapeHtml } from './sanitize-html';

/** GFM's del regex (from marked's source) with the opening/closing delimiter narrowed to exactly `~~`. */
const STRICT_DEL_RULE = /^~~(?=[^\s~])((?:\\[\s\S]|[^\\])*?(?:\\[\s\S]|[^\s~\\]))~~(?=[^~]|$)/;

export function requireDoubleTildeStrikethrough(markedInstance: Marked): void {
  markedInstance.use({
    tokenizer: {
      del(src) {
        const match = STRICT_DEL_RULE.exec(src);
        const text = match?.[1];
        if (!match || text === undefined) return undefined;
        return {
          type: 'del',
          raw: match[0],
          text,
          tokens: this.lexer.inlineTokens(text),
        };
      },
    },
  });
}

/** One LaTeX rule: `$1` is the source; `delimiter` is how the exporters expect it. */
function mathRule(
  name: string,
  level: 'block' | 'inline',
  rule: RegExp,
  delimiter: '$' | '$$'
): TokenizerAndRendererExtension {
  const display = delimiter === '$$' ? 'block' : 'inline';
  return {
    name,
    level,
    start: (src) => {
      // A block opens at the start of a line: a price must not cut a paragraph.
      const found = (level === 'block' ? /(?:^|\n) {0,3}(?=\$\$|\\\[)/ : /\$|\\\(/).exec(src);
      return found ? found.index + (found[0].startsWith('\n') ? 1 : 0) : undefined;
    },
    tokenizer: (src) => {
      const match = rule.exec(src);
      const text = match?.slice(1).find(Boolean)?.trim();
      return match && text
        ? { type: name, raw: match[0], text, after: match.groups?.after ?? '' }
        : undefined;
    },
    renderer: ({ text, after }) => {
      const source = escapeHtml(`${delimiter}${text as string}${delimiter}`);
      const span = `<span data-math-display="${display}">${source}</span>`;
      return level === 'block' ? `<p>${span}${after as string}</p>\n` : span;
    },
  };
}

/**
 * Keep LaTeX as typed, marked the way the page parsers mark it (see
 * `BaseParser.cleanupElement`): to markdown, `\\`, `_` and `*` in a formula are
 * escapes and emphasis. In prose, `$` is also a price or a shell variable and
 * `\[` an escaped bracket. So `$` opens a formula only next to a character,
 * closes one only when no word but an ordinal or plural ending follows and never spans code, and `\[` counts
 * only at the start of a line.
 */
export function keepMath(markedInstance: Marked): void {
  markedInstance.use({
    extensions: [
      mathRule(
        'mathBlock',
        'block',
        /^ {0,3}(?:\$\$((?:\\[\s\S]|[^\\$])+)\$\$|\\\[([\s\S]+?)\\\])(?<after>[.,;:]?)[ \t]*(?:\n+|$)/,
        '$$'
      ),
      mathRule('mathDisplay', 'inline', /^\$\$((?:\\[\s\S]|[^\\$`])+)\$\$/, '$$'),
      mathRule(
        'mathInline',
        'inline',
        /^(?:\$(?![\s$])((?:\\.|[^\\$`\n])+)(?<!\s)\$(?!(?!(?:th|st|nd|rd|s)\b)[\w{])|\\\(([\s\S]+?)\\\))/,
        '$'
      ),
    ],
  });
}
