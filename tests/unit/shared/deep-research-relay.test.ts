/**
 * lo-9001: the wire format between the Deep Research sandboxed
 * iframe (deep-research-frame.ts) and the parent page's content script.
 */

import { describe, it, expect } from 'vitest';
import {
  DEEP_RESEARCH_FRAME_ORIGIN_RE,
  createFrameReportMessage,
  frameTokenOf,
  isFrameReportMessage,
} from '../../../src/shared/deep-research-relay';

describe('DEEP_RESEARCH_FRAME_ORIGIN_RE', () => {
  it('matches the sandbox host from the captured markup', () => {
    expect(
      DEEP_RESEARCH_FRAME_ORIGIN_RE.test(
        'https://connector-openai-deep-research.web-sandbox.oaiusercontent.com'
      )
    ).toBe(true);
  });

  it('rejects the plain oaiusercontent.com host (user file uploads, not the sandbox)', () => {
    expect(DEEP_RESEARCH_FRAME_ORIGIN_RE.test('https://files.oaiusercontent.com')).toBe(false);
  });

  it('rejects an unrelated origin trying to spoof a report', () => {
    expect(DEEP_RESEARCH_FRAME_ORIGIN_RE.test('https://evil.example.com')).toBe(false);
  });
});

describe('isFrameReportMessage', () => {
  it('accepts text and html reports built by createFrameReportMessage', () => {
    expect(isFrameReportMessage(createFrameReportMessage('t', { text: 'report' }))).toBe(true);
    expect(isFrameReportMessage(createFrameReportMessage('t', { html: '<p>r</p>' }))).toBe(true);
  });

  it.each([
    [{ type: 'something-else', token: 't', text: 'x' }],
    [{ type: 'deep_research_report', text: 'no token' }],
    [{ type: 'deep_research_report', token: 't', text: 42 }],
    [null],
    ['a string'],
    [undefined],
  ])('rejects %j', (data) => {
    expect(isFrameReportMessage(data)).toBe(false);
  });
});

describe('frameTokenOf', () => {
  it('reads only its own message type', () => {
    expect(frameTokenOf({ type: 'ai-chat-exporter:frame-token', token: 't' })).toBe('t');
    expect(frameTokenOf({ type: 'other', token: 't' })).toBeUndefined();
    expect(frameTokenOf({ type: 'ai-chat-exporter:frame-token', token: 1 })).toBeUndefined();
    expect(frameTokenOf(null)).toBeUndefined();
  });
});
