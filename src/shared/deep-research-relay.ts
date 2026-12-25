/**
 * How the report rendered in a Deep Research / connector-widget sandboxed
 * iframe (`*.web-sandbox.oaiusercontent.com`) reaches the ChatGPT page's
 * content script. Two messages, joined by a random token:
 *
 * 1. frame -> page, `window.postMessage`: the token only. It says which
 *    `<iframe>` element the token belongs to (`event.source`), nothing else.
 * 2. frame -> background worker -> page, extension messaging: the token and the
 *    report. Only extension code can send on this channel.
 */

/**
 * Origin pattern for the sandboxed connector-widget host. Scoped to the
 * `web-sandbox` subdomain specifically -- not all of `oaiusercontent.com`,
 * which also serves user file uploads -- so a message claiming to be a
 * report from a different `oaiusercontent.com` subdomain is rejected.
 */
export const DEEP_RESEARCH_FRAME_ORIGIN_RE =
  /^https:\/\/[a-z0-9-]+\.web-sandbox\.oaiusercontent\.com$/;

const FRAME_TOKEN_TYPE = 'ai-chat-exporter:frame-token';
const FRAME_REPORT_TYPE = 'deep_research_report';

/**
 * `html` is sanitized markup (structure intact -- headings, lists, tables);
 * `text` is the flattened fallback used when the HTML path failed, came back
 * too large, or captured materially less substance than the text tier would
 * have (see deep-research-frame.ts's `relay()`). Exactly one of the two.
 */
export type FrameReportContent = { html: string } | { text: string };

export interface FrameReportMessage {
  type: typeof FRAME_REPORT_TYPE;
  token: string;
  html?: string;
  text?: string;
}

export function createFrameReportMessage(
  token: string,
  content: FrameReportContent
): FrameReportMessage {
  return { type: FRAME_REPORT_TYPE, token, ...content };
}

export function isFrameReportMessage(data: unknown): data is FrameReportMessage {
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const { type, token, html, text } = data as Record<string, unknown>;
  return (
    type === FRAME_REPORT_TYPE &&
    typeof token === 'string' &&
    (typeof html === 'string' || typeof text === 'string')
  );
}

/** The token in a `postMessage` payload, or undefined when it is not ours. */
export function frameTokenOf(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) {
    return undefined;
  }
  const { type, token } = data as { type?: unknown; token?: unknown };
  return type === FRAME_TOKEN_TYPE && typeof token === 'string' ? token : undefined;
}

/** Hosts whose page may learn a frame's token: the ones that embed the frame. */
export const CHATGPT_PARENT_ORIGINS = ['https://chatgpt.com', 'https://chat.openai.com'] as const;

/**
 * Posts the token once per allowed origin instead of once with `'*'`: the frame
 * cannot read its parent's origin, and the browser drops every call whose
 * target origin is not the real one.
 */
export function postFrameToken(target: Pick<Window, 'postMessage'>, token: string): void {
  for (const origin of CHATGPT_PARENT_ORIGINS) {
    target.postMessage({ type: FRAME_TOKEN_TYPE, token }, origin);
  }
}
