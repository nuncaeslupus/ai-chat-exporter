/**
 * Popup — format grid
 *
 * All six formats are tiles in one radio group on the main screen; the last
 * one used is preselected. These tests drive the real popup.html, so a tile
 * renamed or dropped in the markup fails here.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { mockStoredFormat } from '../../../utils/last-format';
import type { QAPair } from '../../../../src/core/types/conversation';

const mockTabsQuery = vi.fn();
const mockTabsSendMessage = vi.fn();

const EN_MESSAGES: Record<string, string> = {
  exportButtonFormat: 'Save as $1',
  printButtonFormat: 'Print $1',
  printUnavailableFormat: 'Printing is not available for $1',
  formatMenuLabel: 'Format',
  formatNameMD: 'Markdown',
  formatNamePDF: 'PDF',
  formatNameHTML: 'Web page',
  formatNameDOCX: 'Word',
  formatNameTXT: 'Text',
  formatNameJSON: 'JSON',
};

function mockI18n() {
  return {
    getUILanguage: () => 'en',
    getMessage: (key: string, substitutions?: string | string[]) => {
      const message = EN_MESSAGES[key] ?? key;
      if (!substitutions) return message;
      const values = Array.isArray(substitutions) ? substitutions : [substitutions];
      return values.reduce((text, value, i) => text.replace(`$${String(i + 1)}`, value), message);
    },
  };
}

/** The popup's <body> markup, scripts removed by the DOM rather than a regex. */
const POPUP_HTML = bodyWithoutScripts(
  readFileSync(resolve(__dirname, '../../../../src/extension/popup/popup.html'), 'utf-8')
);

function bodyWithoutScripts(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script').forEach((script) => {
    script.remove();
  });
  return doc.body.innerHTML;
}

function pairAt(index: number): QAPair {
  return {
    id: `pair-${String(index)}`,
    index,
    question: { id: `q-${String(index)}`, role: 'user', content: `Question ${String(index)}` },
    answer: { id: `a-${String(index)}`, role: 'assistant', content: `Answer ${String(index)}` },
    selected: true,
  };
}

const CONVERSATION = {
  id: 'conv-1',
  title: 'Gemini Conversation',
  platform: 'gemini',
  pairs: [pairAt(0)],
  url: 'https://gemini.google.com/app/abc',
};

/**
 * Every `loadPopup()` builds a fresh `PopupController`, and its router binds to
 * `document` — which survives the markup being replaced. Left alone, load N
 * leaves N controllers all listening, all re-initializing on the next
 * synthetic `DOMContentLoaded`, and all acting on the same keypress: an
 * ArrowDown moved focus N rows, not one. (With six format rows that wrapped
 * back to a single step at N = 13, which is the only reason the roving-focus
 * test read as green.) Recording what each load binds lets the next one unbind
 * it, so exactly one controller is ever live.
 */
let documentListeners: [string, EventListenerOrEventListenerObject][] = [];

async function loadPopup(): Promise<void> {
  for (const [type, listener] of documentListeners) {
    document.removeEventListener(type, listener);
  }
  documentListeners = [];

  document.body.innerHTML = POPUP_HTML;
  mockTabsSendMessage.mockImplementation((_tabId: number, message: { type: string }) =>
    message.type === 'get_conversation'
      ? Promise.resolve({ success: true, data: CONVERSATION })
      : Promise.resolve({ success: true })
  );
  vi.resetModules();

  const addEventListener = document.addEventListener.bind(document);
  const spy = vi
    .spyOn(document, 'addEventListener')
    .mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options) => {
      documentListeners.push([type, listener]);
      addEventListener(type, listener, options);
    });
  try {
    await import('../../../../src/extension/popup/popup');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.waitFor(() => {
      expect(document.getElementById('status-indicator')?.className).toContain('active');
    });
  } finally {
    spy.mockRestore();
  }
}

function tiles(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('#format-grid [data-format]')];
}

function tileFor(format: string): HTMLButtonElement {
  const tile = document.querySelector<HTMLButtonElement>(`#format-grid [data-format="${format}"]`);
  if (!tile) throw new Error(`no format tile for ${format}`);
  return tile;
}

function checkedFormats(): string[] {
  return tiles()
    .filter((tile) => tile.getAttribute('aria-checked') === 'true')
    .map((tile) => tile.dataset.format ?? '');
}

function printButton(): HTMLButtonElement {
  return document.getElementById('print-button') as HTMLButtonElement;
}

function exportLabel(): string {
  return document.getElementById('export-button-label')?.textContent ?? '';
}

function press(key: string): void {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

describe('popup format grid', () => {
  beforeEach(() => {
    mockTabsQuery.mockReset();
    mockTabsSendMessage.mockReset();
    Object.assign(chrome, {
      tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage, create: vi.fn() },
      runtime: { getManifest: () => ({ version: '1.1.1' }) },
      i18n: mockI18n(),
    });
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://gemini.google.com/app/abc' }]);
  });

  it('shows all six formats as tiles, documents first', async () => {
    await loadPopup();
    expect(tiles().map((tile) => tile.dataset.format)).toEqual([
      'pdf',
      'docx',
      'md',
      'html',
      'txt',
      'json',
    ]);
    expect(document.getElementById('format-grid')?.getAttribute('role')).toBe('radiogroup');
    expect(tiles().every((tile) => tile.getAttribute('role') === 'radio')).toBe(true);
  });

  it('marks exactly one tile, and a click moves the mark, relabels Save and is remembered for the shortcut', async () => {
    const stored = mockStoredFormat('md');
    await loadPopup();
    expect(checkedFormats()).toEqual(['md']);
    expect(exportLabel()).toBe('Save as Markdown');

    tileFor('pdf').click();
    expect(checkedFormats()).toEqual(['pdf']);
    expect(exportLabel()).toBe('Save as PDF');
    // The key the keyboard shortcut and the several-chats page read.
    expect(stored.last_export_format).toBe('pdf');
  });

  it('preselects the format used last time', async () => {
    mockStoredFormat('docx');
    await loadPopup();
    expect(checkedFormats()).toEqual(['docx']);
    expect(exportLabel()).toBe('Save as Word');
  });

  it('ignores a stored format it does not know', async () => {
    mockStoredFormat('epub');
    await loadPopup();
    expect(checkedFormats()).toEqual(['md']);
  });

  it('is a single Tab stop: only the checked tile is tabbable', async () => {
    await loadPopup();
    tileFor('html').click();
    expect(
      tiles()
        .filter((tile) => tile.tabIndex === 0)
        .map((t) => t.dataset.format)
    ).toEqual(['html']);
  });

  it('moves the choice with the arrow keys, wrapping, and with Home/End', async () => {
    await loadPopup();
    tileFor('pdf').focus();
    tileFor('pdf').click();

    press('ArrowRight');
    expect(checkedFormats()).toEqual(['docx']);
    expect(document.activeElement).toBe(tileFor('docx'));

    press('ArrowLeft');
    press('ArrowLeft');
    expect(checkedFormats()).toEqual(['json']);

    press('Home');
    expect(checkedFormats()).toEqual(['pdf']);
    press('End');
    expect(checkedFormats()).toEqual(['json']);
  });

  it('takes print away for Word and gives it back for a printable format', async () => {
    await loadPopup();
    tileFor('docx').click();
    expect(printButton().disabled).toBe(true);
    expect(printButton().title).toBe('Printing is not available for Word');

    tileFor('pdf').click();
    expect(printButton().disabled).toBe(false);
    expect(printButton().title).toBe('Print PDF');
  });
});
