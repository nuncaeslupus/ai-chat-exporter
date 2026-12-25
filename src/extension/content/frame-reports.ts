/**
 * Page side of the embedded-report channel (shared/deep-research-relay.ts):
 * puts each report on its `<iframe>` element, where the ChatGPT parser reads it.
 */

import {
  DEEP_RESEARCH_FRAME_ORIGIN_RE,
  frameTokenOf,
  type FrameReportMessage,
} from '../../shared/deep-research-relay';
import {
  CHATGPT_SELECTORS,
  EMBEDDED_FRAME_REPORT_ATTR,
  EMBEDDED_FRAME_REPORT_HTML_ATTR,
} from '../../core/parsers/chatgpt/selectors';

/** Reports kept while their frame's token has not arrived yet. */
const MAX_WAITING = 20;

const tokens = new WeakMap<HTMLIFrameElement, string>();
const waiting = new Map<string, FrameReportMessage>();

function widgetFrames(): HTMLIFrameElement[] {
  return [
    ...document.querySelectorAll<HTMLIFrameElement>(CHATGPT_SELECTORS.custom.embeddedWidgetFrame),
  ];
}

function stash(frame: HTMLIFrameElement, report: FrameReportMessage): void {
  // HTML preferred when present, so the parser can route it through the same
  // structure-parsing path an ordinary message's HTML already takes.
  if (report.html) {
    frame.setAttribute(EMBEDDED_FRAME_REPORT_HTML_ATTR, report.html);
  } else if (report.text) {
    frame.setAttribute(EMBEDDED_FRAME_REPORT_ATTR, report.text);
  }
}

/**
 * `event.source === frame.contentWindow` works although the frame is
 * cross-origin: `contentWindow` is exposed regardless of origin.
 */
export function handleFrameToken(event: MessageEvent): void {
  if (!DEEP_RESEARCH_FRAME_ORIGIN_RE.test(event.origin)) {
    return;
  }
  const token = frameTokenOf(event.data);
  const frame = token && widgetFrames().find((el) => el.contentWindow === event.source);
  if (!token || !frame) {
    return;
  }
  tokens.set(frame, token);
  const report = waiting.get(token);
  if (report) {
    waiting.delete(token);
    stash(frame, report);
  }
}

/** A report from the background worker; it can arrive before its token does. */
export function handleFrameReport(report: FrameReportMessage): void {
  const frame = widgetFrames().find((el) => tokens.get(el) === report.token);
  if (frame) {
    stash(frame, report);
    return;
  }
  waiting.delete(report.token);
  waiting.set(report.token, report);
  const oldest = waiting.keys().next();
  if (waiting.size > MAX_WAITING && !oldest.done) {
    waiting.delete(oldest.value);
  }
}
