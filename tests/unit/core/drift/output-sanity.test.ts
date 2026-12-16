/**
 * OutputSanity: the half of drift detection that catches a parse which
 * *succeeded* and produced structurally well-formed garbage. The ChatGPT Deep
 * Research case is the reference: nothing errored, nothing missed, and the
 * answer came out as the 13-character sr-only label "ChatGPT said:".
 */
import { describe, it, expect } from 'vitest';
import { checkOutputSanity } from '../../../../src/core/drift/output-sanity';
import type { QAPair } from '../../../../src/core/types';

function pair(question: string, answer: string, index = 0): QAPair {
  return {
    index,
    question: { id: `q${index}`, role: 'user', content: question, timestamp: new Date(0) },
    answer: { id: `a${index}`, role: 'assistant', content: answer, timestamp: new Date(0) },
  } as QAPair;
}

const chrome = ['ChatGPT said:', 'You said:'];

describe('checkOutputSanity', () => {
  it('fires no-pairs when the DOM had turns but nothing was extracted', () => {
    const findings = checkOutputSanity({
      pairs: [],
      turnCount: 6,
      turnTextLengths: [],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).toContain('no-pairs');
  });

  it('does not fire no-pairs on a page with no turns at all', () => {
    const findings = checkOutputSanity({
      pairs: [],
      turnCount: 0,
      turnTextLengths: [],
      chromeStrings: chrome,
    });
    expect(findings).toEqual([]);
  });

  it('fires chrome-as-content when the answer is a UI label', () => {
    const findings = checkOutputSanity({
      pairs: [pair('What is X?', 'ChatGPT said:')],
      turnCount: 1,
      turnTextLengths: [529],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).toContain('chrome-as-content');
  });

  it('fires content-shortfall when a long turn yields almost nothing', () => {
    const findings = checkOutputSanity({
      pairs: [pair('What is X?', 'ChatGPT said:')],
      turnCount: 1,
      turnTextLengths: [529],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).toContain('content-shortfall');
  });

  it('does NOT fire content-shortfall on a legitimately terse answer', () => {
    // "Yes." from a 40-character turn is a real answer, not drift. This is the
    // regression that killed the original "under 20 characters" rule.
    const findings = checkOutputSanity({
      pairs: [pair('Is X true?', 'Yes.')],
      turnCount: 1,
      turnTextLengths: [40],
      chromeStrings: chrome,
    });
    expect(findings).toEqual([]);
  });

  it('fires empty-answer only on empty or whitespace content', () => {
    const findings = checkOutputSanity({
      pairs: [pair('Q', '   ')],
      turnCount: 1,
      turnTextLengths: [-1],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).toContain('empty-answer');
  });

  it('fires no-question when a pair is half-formed', () => {
    const findings = checkOutputSanity({
      pairs: [pair('', 'A real answer with plenty of text in it.')],
      turnCount: 2,
      turnTextLengths: [-1],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).toContain('no-question');
  });

  it('fires no-question unless the parser claims it synthesised the side', () => {
    // The rule is at full strength for every platform that does not pass
    // `synthesizedQuestions`. Inferring the allowance from `turnCount` instead
    // disabled the rule outright on any parser that emits one pair per turn
    // container -- Gemini does -- because `pairs * 2 - turnCount` then always
    // covers every finding the rule could raise.
    const halfFormed = [pair('', 'A real answer with plenty of text in it.')];
    const input = {
      pairs: halfFormed,
      turnCount: 1,
      turnTextLengths: [-1],
      chromeStrings: chrome,
    };

    expect(checkOutputSanity(input).map((f) => f.rule)).toContain('no-question');
    expect(checkOutputSanity({ ...input, synthesizedQuestions: [0] })).toEqual([]);
  });

  it('excuses only the pairs the parser named, not one finding per claim', () => {
    // The allowance is not a switch: a parser that invented the first pair's
    // question must still hear about the second half-formed pair.
    const findings = checkOutputSanity({
      pairs: [
        pair('', 'A real answer with plenty of text in it.'),
        pair('', 'Another real answer, equally full of text.'),
      ],
      turnCount: 2,
      turnTextLengths: [-1, -1],
      chromeStrings: chrome,
      synthesizedQuestions: [0],
    });
    expect(findings.map((f) => f.rule)).toEqual(['no-question']);
    expect(findings[0]?.detail).toContain('pair 1');
  });

  it("cannot spend one pair's allowance on another pair's read failure", () => {
    // The reason this takes indexes and not a count. ChatGPT's scheduled-task
    // turn is a genuine question-less pair, and a count would let it buy
    // silence for the NEXT pair -- a question that really was asked and really
    // was missed. Order matters to a count and not to indexes, so the
    // synthesised pair deliberately comes first.
    const findings = checkOutputSanity({
      pairs: [
        pair('', 'The scheduled task fired and here is its report.'),
        pair('', 'An answer whose question the parser failed to read.'),
      ],
      turnCount: 3,
      turnTextLengths: [-1, -1],
      chromeStrings: chrome,
      synthesizedQuestions: [0],
    });
    expect(findings.map((f) => f.rule)).toContain('no-question');
    expect(findings.filter((f) => f.rule === 'no-question')).toHaveLength(1);
    expect(findings.find((f) => f.rule === 'no-question')?.detail).toContain('pair 1');
  });

  it('never lets a synthesised question excuse a missing answer', () => {
    // Only questions are ever synthesised -- a user turn awaiting its reply is
    // skipped as pending -- so an empty ANSWER is always a read failure. The
    // pair is listed as synthesised and still has to be reported.
    const findings = checkOutputSanity({
      pairs: [pair('A question that was really asked', '')],
      turnCount: 2,
      turnTextLengths: [-1],
      chromeStrings: chrome,
      synthesizedQuestions: [0],
    });
    expect(findings.map((f) => f.rule)).toContain('no-question');
    expect(findings.find((f) => f.rule === 'no-question')?.detail).toContain('no answer');
  });

  it('fires turns-dropped when the DOM held more turns than the pairs account for (PAR-1)', () => {
    // Three turn containers (e.g. a custom-GPT greeting, a question, an
    // answer) but only one pair came out: the greeting was silently dropped.
    const findings = checkOutputSanity({
      pairs: [pair('question two', 'answer two')],
      turnCount: 3,
      turnTextLengths: [-1],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).toContain('turns-dropped');
  });

  it('does NOT fire turns-dropped on a healthy 1-pair-per-2-turns conversation', () => {
    const findings = checkOutputSanity({
      pairs: [pair('What is X?', 'X is Y.')],
      turnCount: 2,
      turnTextLengths: [-1],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).not.toContain('turns-dropped');
  });

  it('returns nothing for a healthy conversation', () => {
    const findings = checkOutputSanity({
      pairs: [
        pair('What is the capital of France?', 'Paris is the capital of France.', 0),
        pair('And of Spain?', 'Madrid is the capital of Spain.', 1),
      ],
      turnCount: 2,
      turnTextLengths: [40, 38],
      chromeStrings: chrome,
    });
    expect(findings).toEqual([]);
  });

  it('suppresses content-shortfall when the turn length is unknown', () => {
    const findings = checkOutputSanity({
      pairs: [pair('Q', 'A')],
      turnCount: 1,
      turnTextLengths: [-1],
      chromeStrings: chrome,
    });
    expect(findings.map((f) => f.rule)).not.toContain('content-shortfall');
  });
});

describe('non-text answers (issue #365)', () => {
  const run = (p: QAPair) =>
    checkOutputSanity({ pairs: [p], turnCount: 1, turnTextLengths: [1000], chromeStrings: [] }).map(
      (f) => f.rule
    );
  const withAnswer = (extra: Partial<QAPair['answer']>): QAPair => {
    const p = pair('Draw a cat', '');
    p.answer = { ...p.answer, ...extra };
    return p;
  };

  it('an empty answer with only an inline <img> still trips the rules', () => {
    expect(run(withAnswer({ htmlContent: '<p><img src="icon.png"></p>' }))).toEqual(
      expect.arrayContaining(['empty-answer', 'content-shortfall', 'no-question'])
    );
  });

  it.each([
    [
      'a Gemini generated image',
      { htmlContent: '<generated-image><img src="x"></generated-image>' },
    ],
    ['metadata.images', { metadata: { images: [{ src: 'x' }] } }],
    ['metadata.media', { metadata: { media: [{ kind: 'video' as const, src: 'x' }] } }],
  ])('%s counts as an answer', (_label, extra) => {
    expect(run(withAnswer(extra))).toEqual([]);
  });
});
