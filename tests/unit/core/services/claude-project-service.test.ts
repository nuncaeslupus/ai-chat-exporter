/**
 * Whole-project export for classic Claude projects. The API shapes below copy
 * the field names claude.ai returned when probed live (2026-12-18); every
 * value is invented.
 */

import { describe, it, expect } from 'vitest';
import {
  buildProjectConversation,
  extractProjectId,
  toClaudeProjectSummary,
} from '../../../../src/core/services/claude-project-service';
import type { QAPair } from '../../../../src/core/types';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const PROJECT = '01a23e24-0000-4000-8000-000000000001';

const pair = (id: string, q: string, a: string): QAPair => ({
  id,
  index: 0,
  selected: true,
  question: { id: `${id}-q`, role: 'user', content: q },
  answer: { id: `${id}-a`, role: 'assistant', content: a },
});

describe('extractProjectId', () => {
  it('reads the uuid off a classic project page only', () => {
    expect(extractProjectId(`https://claude.ai/project/${PROJECT}`)).toBe(PROJECT);
    expect(extractProjectId(`https://claude.ai/chat/${PROJECT}`)).toBeNull();
    expect(extractProjectId('https://claude.ai/code/project/chan_01ABC')).toBeNull();
    expect(extractProjectId(`https://example.com/project/${PROJECT}`)).toBeNull();
  });
});

describe('toClaudeProjectSummary', () => {
  it('keeps names and instructions and drops knowledge file contents', () => {
    const summary = toClaudeProjectSummary(
      { uuid: PROJECT, name: 'Weekend project', prompt_template: '  Be brief.  ' },
      [
        { uuid: 'c1', name: 'Garden planning' },
        { uuid: 'c2', name: 'Soup recipes' },
      ],
      [{ uuid: 'd1', file_name: 'notes.md', content: 'SECRET DOC BODY' }],
      { data: [{ file_uuid: 'f1', file_name: 'plan.pdf' }] }
    );

    expect(summary).toEqual({
      name: 'Weekend project',
      instructions: 'Be brief.',
      chats: [
        { uuid: 'c1', name: 'Garden planning' },
        { uuid: 'c2', name: 'Soup recipes' },
      ],
      files: ['notes.md', 'plan.pdf'],
    });
    expect(JSON.stringify(summary)).not.toContain('SECRET');
  });

  it('survives missing or malformed lists', () => {
    expect(toClaudeProjectSummary(null, { error: 'x' }, undefined, 'nope')).toEqual({
      name: '',
      instructions: '',
      chats: [],
      files: [],
    });
  });
});

describe('buildProjectConversation', () => {
  const summary = {
    name: 'Weekend project',
    instructions: 'Be brief.',
    chats: [],
    files: ['notes.md'],
  };

  it('puts instructions and a contents list first, then each chat under its own section', () => {
    const conversation = buildProjectConversation(
      summary,
      [
        { name: 'Garden planning', pairs: [pair('a', 'Q1', 'A1'), pair('b', 'Q2', 'A2')] },
        { name: 'Soup recipes', pairs: [pair('c', 'Q3', 'A3')] },
      ],
      `https://claude.ai/project/${PROJECT}`
    );

    expect(conversation.title).toBe('Weekend project');
    expect(conversation.platform).toBe('claude');
    expect(conversation.pairs.map((p) => p.section)).toEqual([
      'Project instructions',
      'Contents',
      'Garden planning',
      undefined,
      'Soup recipes',
    ]);
    expect(conversation.pairs.map((p) => p.index)).toEqual([0, 1, 2, 3, 4]);
    expect(conversation.pairs[0]?.question.content).toBe('');
    expect(conversation.pairs[0]?.answer.content).toBe('Be brief.\n\nKnowledge files:\n- notes.md');
    expect(conversation.pairs[1]?.answer.content).toBe('1. Garden planning\n2. Soup recipes');
    // Line by line in HTML too, or PDF and Word run the lines together.
    expect(conversation.pairs[0]?.answer.htmlContent).toBe(
      '<p>Be brief.</p><p>Knowledge files:</p><p>- notes.md</p>'
    );
    expect(conversation.pairs[1]?.answer.htmlContent).toBe(
      '<ol><li>Garden planning</li><li>Soup recipes</li></ol>'
    );
    // Nobody's turn: exporters print no "Claude" label above these.
    expect(conversation.pairs.slice(0, 2).map((p) => p.answer.role)).toEqual(['system', 'system']);
  });

  it('skips the instructions block when there is nothing to say, and names untitled chats', () => {
    const conversation = buildProjectConversation(
      { name: '', instructions: '', chats: [], files: [] },
      [{ name: '', pairs: [pair('a', 'Q1', 'A1')] }],
      `https://claude.ai/project/${PROJECT}`
    );

    expect(conversation.title).toBe('Claude Project');
    expect(conversation.pairs.map((p) => p.section)).toEqual(['Chat 1']);
  });
});
