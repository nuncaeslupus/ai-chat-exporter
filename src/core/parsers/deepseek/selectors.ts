/**
 * DeepSeek DOM selectors
 *
 * Measured live on chat.deepseek.com on 2026-12-23. Most class names there are
 * build hashes (`_63c77b1`, `d29f3d7d`) and must never be selected on; the
 * `ds-*` and `md-code-block` names belong to DeepSeek's own component library
 * and are the durable identity, with `data-virtual-list-item-key` for the row.
 */

import type { SelectorSet } from '../../types';

export const DEEPSEEK_SELECTORS = {
  conversationContainer: '.ds-virtual-list-items, .ds-virtual-list',
  // One row per message. The key is the message's own number (1, 2, 3...); a
  // message sent since the page was loaded has a negative one until a reload.
  messageElement: '[data-virtual-list-item-key]',
  // A question has text, or only attachments. "No `.ds-markdown`" is not enough:
  // an answer that has not started yet is an empty `.ds-message`.
  userMessage:
    '.ds-message:has(.ds-collapsible-text), .ds-message:not(:has(.ds-markdown)):has([tabindex]:not([role="button"]))',
  assistantMessage: '.ds-message:not(:has(.ds-collapsible-text))',
  // The answer only: the DeepThink reasoning and the "Found 18 web pages" steps
  // are `.ds-markdown` too, but inside `.ds-think-content`. Left out like every
  // other platform's reasoning.
  messageContent: '.ds-assistant-message-main-content',
  // No paging of old messages was seen (live 2026-12-23), so this short
  // wait is a precaution. It also restores the scroll position from the bottom,
  // which DeepSeek needs: it guesses the height of rows it has not shown yet.
  olderTurns: { waitMs: 1000 },
  custom: {
    /** The question's text, without its attachments. Newlines are literal. */
    userText: '.ds-collapsible-text',
    /** One attached file or picture above the question's text. */
    attachment: '.ds-message > :not(:has(.ds-collapsible-text)) [tabindex]',
    codeBlock: '.md-code-block',
    /** Holds the language name and the Copy / Download / Run buttons. */
    codeBanner: '.md-code-block-banner-wrap',
    /** Only Mermaid blocks have tabs (Diagram / Code); they carry no name. */
    codeTabs: '[role="tablist"]',
    citation: '.ds-markdown-cite',
    taskCheckbox: '.ds-markdown-task-checkbox',
    // Rows are mounted and unmounted as the chat scrolls.
    scrollContainer: '.ds-virtual-list',
    // The action bar joins the row, after the message, once the answer is done
    // or stopped (also when stopped before any text). A question always has
    // one, also when it failed to send.
    streamingTurn: '[data-virtual-list-item-key]:last-child > .ds-message:last-child',
    // The "Code" tab of a Mermaid block: it opens on its drawing, with its
    // source not in the DOM. By position, as the label is translated; and not
    // by the drawing, which is only there a moment after the row is mounted.
    sourceTab:
      '.ds-assistant-message-main-content .md-code-block [role="tab"][aria-selected="false"]:last-child',
  },
} as const satisfies SelectorSet;

/**
 * DeepSeek URL patterns for detection
 */
export const DEEPSEEK_URL_PATTERNS = [/^https?:\/\/chat\.deepseek\.com/];

/**
 * Check if a URL matches DeepSeek
 */
export function isDeepSeekUrl(url: string): boolean {
  return DEEPSEEK_URL_PATTERNS.some((pattern) => pattern.test(url));
}
