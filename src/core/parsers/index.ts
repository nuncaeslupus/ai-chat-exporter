/**
 * Parser module exports and registry
 */

import type { Platform, ParserFactory, ParserRegistry } from '../types';
import { ChatGPTParser } from './chatgpt';
import { ClaudeParser } from './claude';
import { DeepSeekParser } from './deepseek';
import { GeminiParser } from './gemini';
import { GrokParser } from './grok';

// Re-export parsers
export { BaseParser } from './base-parser';
export { ChatGPTParser } from './chatgpt';
export { CHATGPT_SELECTORS, isChatGPTUrl } from './chatgpt';
export { ClaudeParser } from './claude';
export { CLAUDE_SELECTORS, isClaudeUrl } from './claude';
export { GeminiParser } from './gemini';
export { GEMINI_SELECTORS, isGeminiUrl } from './gemini';
export { DeepSeekParser } from './deepseek';
export { DEEPSEEK_SELECTORS, isDeepSeekUrl } from './deepseek';
export { GrokParser } from './grok';
export { GROK_SELECTORS, isGrokUrl } from './grok';

/**
 * Registry of available parsers. Each factory takes the `Document` to parse,
 * so the same map serves both the live page (`detectParser()`) and an
 * arbitrary document (tests, drift tooling).
 *
 * Importing this file brings in every parser: the content script loads only its
 * own site's, through `load-detector.ts`.
 */
export const parserRegistry: ParserRegistry = new Map<Platform, ParserFactory>([
  ['chatgpt', (doc) => new ChatGPTParser(doc)],
  ['claude', (doc) => new ClaudeParser(doc)],
  ['gemini', (doc) => new GeminiParser(doc)],
  ['deepseek', (doc) => new DeepSeekParser(doc)],
  ['grok', (doc) => new GrokParser(doc)],
]);

/**
 * Detect the current platform and return the appropriate parser
 */
export function detectParser(doc: Document = document): ReturnType<ParserFactory> | null {
  for (const [, factory] of parserRegistry) {
    const parser = factory(doc);
    if (parser.canParse()) {
      return parser;
    }
  }

  return null;
}
