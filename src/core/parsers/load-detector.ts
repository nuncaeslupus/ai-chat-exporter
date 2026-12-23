/**
 * The parser for the page this script runs on, loaded by itself: the content
 * script is on every supported page, and each needs only its own site's parser.
 */

import type { IParser, Platform } from '../types';
import { bulkPlatformFor } from '../../shared/bulk';

type ParserClass = new (doc: Document) => IParser;

export const PARSER_LOADERS: Partial<Record<Platform, () => Promise<ParserClass>>> = {
  chatgpt: async () => (await import('./chatgpt')).ChatGPTParser,
  claude: async () => (await import('./claude')).ClaudeParser,
  gemini: async () => (await import('./gemini')).GeminiParser,
  deepseek: async () => (await import('./deepseek')).DeepSeekParser,
  grok: async () => (await import('./grok')).GrokParser,
};

/** Resolves to a function that returns a parser while the page shows a chat. */
export async function loadDetector(doc: Document = document): Promise<() => IParser | null> {
  const platform = bulkPlatformFor(doc.location.href);
  const Parser = platform && (await PARSER_LOADERS[platform]?.());
  return () => {
    if (!Parser) return null;
    const parser = new Parser(doc);
    return parser.canParse() ? parser : null;
  };
}
