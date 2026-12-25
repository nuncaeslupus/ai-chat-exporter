/**
 * Grok DOM selectors
 *
 * Measured live on grok.com on 2026-12-23. Class names there are build hashes
 * (`grok-1goee9j`) and must never be selected on; the `data-*` attributes name
 * every part of the chat, and labels are translated.
 */

import { getMessage } from '../../../shared/i18n';
import type { SelectorSet } from '../../types';

export const GROK_SELECTORS = {
  conversationContainer: '[data-testid="chat-transcript-scroller"]',
  // One row per message. The rows with a kind are spacers. A row is empty until
  // its message is drawn: on opening a chat, answers come a second after questions.
  messageElement: '[data-plane-row]:not([data-plane-row-kind])',
  userMessage: '[data-testid="user-message"]',
  assistantMessage: '[data-testid="assistant-message"]',
  // Without the "Thought for 11s" steps, which are in `conversation-trace-slot`.
  messageContent: '[data-response-markdown]',
  custom: {
    /** Carries the message's own id, the one Grok's API uses. */
    message: '[id^="response-"]',
    /** The question's text. Newlines are literal. */
    userText: '[data-bubble-text]',
    /** An uploaded picture; its button is labelled with the file name. */
    attachedImage: '[data-testid="user-turn-attachments"] [data-user-media-tile]',
    /** An uploaded file, shown as a chip with its name. */
    attachedFile: '[data-testid="user-turn-attachments"] [data-attachment]',
    /** What Grok writes in place of an answer that was stopped before it began. */
    stoppedNote: '[data-testid="assistant-message"] > p',
    /** The site's icon inside a link, which would replace the link's text. */
    linkIcon: 'a img[alt=""]',
    taskCheckbox: '[role="checkbox"]',
    /** A formula on its own line: a direct child of the answer, not a paragraph. */
    displayFormula: '.katex-display',
    codeBlock: '[data-markdown-code]',
    /** Copy, download and the like: Grok leaves these out of its own PDF. */
    chrome: '[data-pdf-exclude], [hidden]',
    generatedImages: '[data-testid="generated-image-row"]',
    // Rows are mounted and unmounted as the chat scrolls.
    scrollContainer: '[data-testid="chat-transcript-scroller"]',
    // The composer's Stop button is there from sending until the answer ends.
    streamingTurn: '[data-testid="composer-stop"]',
    /** A row whose message is not drawn yet. */
    pendingTurn: '[data-plane-row]:not([data-plane-row-kind]):empty',
  },
} as const satisfies SelectorSet;

/** Stands for a diagram whose source is not on the page. */
export const diagramPlaceholder = (): string => `[${getMessage('artifactTypeDiagram')}]`;

/**
 * Grok URL patterns for detection
 */
export const GROK_URL_PATTERNS = [/^https?:\/\/grok\.com(?:[/?#]|$)/];

/**
 * Check if a URL matches Grok
 */
export function isGrokUrl(url: string): boolean {
  return GROK_URL_PATTERNS.some((pattern) => pattern.test(url));
}
