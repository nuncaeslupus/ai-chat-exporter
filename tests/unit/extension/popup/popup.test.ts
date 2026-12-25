/**
 * Popup - degraded-export reporting tests
 *
 * Regression coverage for lo-872a: when Claude artifact enrichment is skipped
 * (DOM/API shape mismatch), the popup must show the user a warning instead of
 * closing as if the export were complete.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { createTestQAPair } from '../../../utils/exporter-helpers';

const mockTabsQuery = vi.fn();
const mockTabsSendMessage = vi.fn();

/**
 * Real English translations for the keys these tests exercise, mirroring
 * _locales/en/messages.json. Mocking chrome.i18n (rather than leaving it
 * undefined) lets these tests prove strings actually route through
 * getMessage() instead of relying on its test-environment fallback (which
 * returns the bare key and would mask a hardcoded literal just as easily).
 */
const EN_MESSAGES: Record<string, string> = {
  savedPath: 'Saved to Downloads as $1',
  statusReady: 'Ready',
  statusNotSupported: 'Not supported',
  statusNoConversation: 'No conversation',
  statusReloadNeeded: 'Reload needed',
  statusNoActiveTab: 'No active tab',
  statusArtifactsMissing: 'Artifacts missing',
  statusExportFailed: 'Export failed',
  statusPrintFailed: 'Print failed',
  statusPreferenceSaveFailed: 'Save failed',
  errorNoActiveTabFound: 'No active tab found',
  conversationUntitled: 'Untitled',
  qaSelectionSelectAll: 'Select all',
  qaSelectionDeselectAll: 'Deselect all',
};

function mockI18n(messages: Record<string, string> = EN_MESSAGES) {
  return {
    getUILanguage: () => 'en',
    getMessage: (key: string, substitutions?: string | string[]) => {
      const message = messages[key] ?? key;
      if (!substitutions) return message;
      const values = Array.isArray(substitutions) ? substitutions : [substitutions];
      return values.reduce((text, value, i) => text.replace(`$${String(i + 1)}`, value), message);
    },
  };
}

/** The subset of popup.html that popup.ts touches. */
const POPUP_DOM = `
  <div class="status-indicator" id="status-indicator">
    <span class="status-dot"></span>
    <span class="status-text" id="status-text">Detecting...</span>
  </div>
  <section id="not-supported-section" style="display: none;">
    <span id="supported-platforms-list"></span>
  </section>
  <div id="main-content">
    <img id="platform-icon" />
    <div id="conversation-title">-</div>
    <div id="conversation-meta">-</div>
    <section id="qa-selection-section" style="display: none;">
      <button type="button" id="qa-selection-toggle-all"></button>
      <ul id="qa-selection-list"></ul>
      <div id="qa-selection-count"></div>
    </section>
    <img id="format-icon" />
    <select id="format-select" disabled><option value="md">Markdown</option></select>
    <button id="export-button" disabled></button>
    <button id="print-button" disabled></button>
    <p id="saved-path"></p>
    <button id="saved-again"></button>
    <input type="checkbox" id="option-show-meta-info" />
    <fieldset class="option-row option-row--choice">
      <legend data-i18n="optionFontScale">Text size</legend>
      <label><input type="radio" name="option-font-scale" value="compact" /></label>
      <label><input type="radio" name="option-font-scale" value="normal" /></label>
      <label><input type="radio" name="option-font-scale" value="large" /></label>
    </fieldset>
  </div>
`;

/**
 * Swap the stateless chrome.storage.local stub (vitest.setup.ts always
 * resolves get() to {}) for a real in-memory store, so preferences set via
 * one call are visible to a later get() within the same test — the same
 * round-trip a real browser restart relies on.
 */
function mockStatefulSyncStorage() {
  const store: Record<string, unknown> = {};
  Object.assign(chrome.storage.local, {
    get: (key: string) => Promise.resolve({ [key]: store[key] }),
    set: (items: Record<string, unknown>) => {
      Object.assign(store, items);
      return Promise.resolve();
    },
  });
}

const CONVERSATION = {
  id: 'conv-1',
  title: 'Test conversation',
  platform: 'claude',
  pairs: [createTestQAPair(0, 'First question', 'First answer')],
  url: 'https://claude.ai/chat/abc',
};

/** Boot the popup and wait until it reports the page is ready. */
async function loadPopup() {
  document.body.innerHTML = POPUP_DOM;
  vi.resetModules();
  await import('../../../../src/extension/popup/popup');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  await vi.waitFor(() => {
    expect(document.getElementById('status-indicator')?.className).toContain('active');
  });
}

/** Respond per message type so repeated calls stay consistent. */
function respondWith(exportResponse: Record<string, unknown>) {
  mockTabsSendMessage.mockImplementation((_tabId: number, message: { type: string }) => {
    if (message.type === 'get_conversation') {
      return Promise.resolve({ success: true, data: CONVERSATION });
    }
    return Promise.resolve(exportResponse);
  });
}

describe('popup degraded-export reporting', () => {
  beforeEach(() => {
    mockTabsQuery.mockReset();
    mockTabsSendMessage.mockReset();
    Object.assign(chrome, {
      tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage, create: vi.fn() },
      i18n: mockI18n(),
    });
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://claude.ai/chat/abc' }]);
  });

  it('shows a warning in the popup when the export comes back degraded', async () => {
    respondWith({
      success: true,
      warning: 'Artifact contents were left out of this export.',
    });

    await loadPopup();
    document.getElementById('export-button')?.click();

    const statusText = document.getElementById('status-text');
    await vi.waitFor(() => {
      expect(statusText?.textContent).toBe('Artifacts missing');
    });
    expect(document.getElementById('status-indicator')?.className).toContain('warning');
    // The full reason stays readable in the tooltip — the badge itself is a
    // narrow no-wrap label.
    expect(document.getElementById('status-indicator')?.getAttribute('title')).toContain(
      'Artifact contents were left out'
    );
  });

  it('shows the Saved screen, not a warning, when the export is complete', async () => {
    respondWith({ success: true });

    await loadPopup();
    document.getElementById('export-button')?.click();

    await vi.waitFor(() => {
      expect(document.body.dataset.uiState).toBe('saved');
    });
    expect(document.getElementById('saved-path')?.textContent).toContain('.md');
    expect(document.getElementById('status-text')?.textContent).not.toBe('Artifacts missing');
  });

  it('goes back to the format grid from the Saved screen', async () => {
    respondWith({ success: true });

    await loadPopup();
    document.getElementById('export-button')?.click();
    await vi.waitFor(() => {
      expect(document.body.dataset.uiState).toBe('saved');
    });

    document.getElementById('saved-again')?.click();
    expect(document.body.dataset.uiState).toBe('ready');
  });

  it('routes the print-failure status text through getMessage() rather than a hardcoded literal', async () => {
    // Distinct from the real EN string on purpose: if popup.ts still hardcodes
    // 'Print failed' instead of calling getMessage('statusPrintFailed'), this
    // mocked translation would never surface and the assertion below fails.
    const translatedMarker = '__I18N_STATUS_PRINT_FAILED__';
    Object.assign(chrome, {
      i18n: mockI18n({ ...EN_MESSAGES, statusPrintFailed: translatedMarker }),
    });
    mockTabsSendMessage.mockImplementation((_tabId: number, message: { type: string }) => {
      if (message.type === 'get_conversation') {
        return Promise.resolve({ success: true, data: CONVERSATION });
      }
      if (message.type === 'print_conversation') {
        return Promise.reject(new Error('print backend unavailable'));
      }
      return Promise.resolve({ success: true });
    });

    await loadPopup();
    document.getElementById('print-button')?.click();

    await vi.waitFor(() => {
      expect(document.getElementById('status-text')?.textContent).toBe(translatedMarker);
    });
  });

  // TYPE-1 (high): handlePrint only checked `response?.warning`, never
  // `response?.success` — a content-script failure (`{success: false,
  // error}`, e.g. a blocked print popup) was read as a clean print and the
  // popup closed on it with no explanation.
  it('does not close the popup on a failed print, and shows the error', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    mockTabsSendMessage.mockImplementation((_tabId: number, message: { type: string }) => {
      if (message.type === 'get_conversation') {
        return Promise.resolve({ success: true, data: CONVERSATION });
      }
      if (message.type === 'print_conversation') {
        return Promise.resolve({ success: false, error: 'errorPrintPopupBlocked' });
      }
      return Promise.resolve({ success: true });
    });

    await loadPopup();
    document.getElementById('print-button')?.click();

    await vi.waitFor(() => {
      expect(document.getElementById('status-text')?.textContent).toBe('Print failed');
    });
    expect(close).not.toHaveBeenCalled();
  });
});

describe('popup export options', () => {
  beforeEach(() => {
    mockTabsQuery.mockReset();
    mockTabsSendMessage.mockReset();
    mockStatefulSyncStorage();
    Object.assign(chrome, {
      tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage, create: vi.fn() },
      i18n: mockI18n(),
    });
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://claude.ai/chat/abc' }]);
    respondWith({ success: true });
  });

  it('reflects the persisted metadata/timestamp preferences in the toggles on load', async () => {
    await chrome.storage.local.set({
      user_preferences: { showMetaInfo: false },
    });

    await loadPopup();

    expect((document.getElementById('option-show-meta-info') as HTMLInputElement).checked).toBe(
      false
    );
  });

  it('persists the meta-info toggle change to storage', async () => {
    await loadPopup();

    const toggle = document.getElementById('option-show-meta-info') as HTMLInputElement;
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));

    await vi.waitFor(async () => {
      const stored = await chrome.storage.local.get('user_preferences');
      expect((stored.user_preferences as { showMetaInfo: boolean }).showMetaInfo).toBe(false);
    });
  });

  it('reflects the persisted text-size step on load', async () => {
    await chrome.storage.local.set({ user_preferences: { fontScale: 'compact' } });

    await loadPopup();

    const checked = [
      ...document.querySelectorAll<HTMLInputElement>('input[name="option-font-scale"]'),
    ].filter((input) => input.checked);
    expect(checked.map((input) => input.value)).toEqual(['compact']);
  });

  it('persists a text-size change to storage', async () => {
    await loadPopup();

    const large = document.querySelector<HTMLInputElement>(
      'input[name="option-font-scale"][value="large"]'
    )!;
    large.checked = true;
    large.dispatchEvent(new Event('change'));

    await vi.waitFor(async () => {
      const stored = await chrome.storage.local.get('user_preferences');
      expect((stored.user_preferences as { fontScale: string }).fontScale).toBe('large');
    });
  });

  // TYPE-1 (medium/low): a rejected preference write left the checkbox
  // showing the new value forever — the DOM flip happens before the (now
  // failing) write, and nothing put it back. `chrome.storage.local` rethrows
  // on failure (signed out of sync, an enterprise policy, a quota limit).
  it('reports a failure and resnaps the toggle when the preference write fails', async () => {
    await loadPopup();

    const realSet = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = vi.fn().mockRejectedValueOnce(new Error('quota exceeded'));

    const toggle = document.getElementById('option-show-meta-info') as HTMLInputElement;
    expect(toggle.checked).toBe(true); // default before the failed flip below
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));

    await vi.waitFor(() => {
      expect(document.getElementById('status-text')?.textContent).toBe('Save failed');
    });
    // The toggle must not keep showing a value that was never actually saved.
    expect(toggle.checked).toBe(true);

    chrome.storage.local.set = realSet;
  });
});

describe('popup export options accessibility', () => {
  it('associates the meta-info toggle with a real label', () => {
    const html = readFileSync(
      resolve(__dirname, '../../../../src/extension/popup/popup.html'),
      'utf-8'
    );
    for (const id of ['option-show-meta-info']) {
      const labelTag = new RegExp(`<label[^>]*for="${id}"[^>]*>`).exec(html)?.[0];
      expect(labelTag).toBeDefined();
      const inputTag = new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(html)?.[0];
      expect(inputTag).toBeDefined();
    }
  });

  it('names the text-size group with a legend and wraps each step in its own label', () => {
    const html = readFileSync(
      resolve(__dirname, '../../../../src/extension/popup/popup.html'),
      'utf-8'
    );
    const fieldset = /<fieldset[^>]*option-row--choice[\s\S]*?<\/fieldset>/g.exec(
      html.slice(html.indexOf('data-i18n="optionFontScale"') - 200)
    )?.[0];
    expect(fieldset).toBeDefined();
    expect(fieldset).toMatch(/<legend[^>]*data-i18n="optionFontScale"/);
    // A wrapping <label> per radio, so the step's text is its accessible name.
    expect(fieldset?.match(/<label[^>]*>\s*<input type="radio"/g)).toHaveLength(3);
  });
});

describe('popup status region accessibility', () => {
  it('marks the status indicator as an ARIA live region so screen readers hear state changes', () => {
    const html = readFileSync(
      resolve(__dirname, '../../../../src/extension/popup/popup.html'),
      'utf-8'
    );
    const statusIndicatorTag = /<div[^>]*id="status-indicator"[^>]*>/.exec(html)?.[0];
    expect(statusIndicatorTag).toBeDefined();
    // role="status" is the ARIA idiom for a non-critical, polite live region
    // (implies aria-live="polite" + aria-atomic="true") — appropriate here
    // since the badge is the extension's only feedback channel and every
    // state change (including errors) must reach assistive tech, but a
    // popup the user is actively driving doesn't need an interrupting
    // role="alert" for routine Ready/Exporting transitions.
    expect(statusIndicatorTag).toMatch(/role="status"/);
  });
});

describe('popup platform gate', () => {
  beforeEach(() => {
    mockTabsQuery.mockReset();
    mockTabsSendMessage.mockReset();
    Object.assign(chrome, {
      tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage, create: vi.fn() },
      runtime: { getManifest: () => ({ version: '9.9.9' }) },
      i18n: mockI18n(),
    });
  });

  it('treats every registered platform as supported, including gemini', async () => {
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://gemini.google.com/app/abc' }]);
    mockTabsSendMessage.mockResolvedValue({
      success: true,
      data: { ...CONVERSATION, platform: 'gemini', url: 'https://gemini.google.com/app/abc' },
    });
    await loadPopup();
    expect(document.getElementById('main-content')?.style.display).not.toBe('none');
  });

  it('renders the version from the manifest rather than a hardcoded string', async () => {
    document.body.innerHTML = POPUP_DOM + '<span id="popup-version" data-version></span>';
    vi.resetModules();
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://claude.ai/chat/abc' }]);
    mockTabsSendMessage.mockResolvedValue({ success: true, data: CONVERSATION });
    await import('../../../../src/extension/popup/popup');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.waitFor(() => {
      expect(document.getElementById('popup-version')?.textContent).toBe('v9.9.9');
    });
  });
});

describe('popup Q&A pair selection (lo-adf1)', () => {
  const CONVERSATION_WITH_PAIRS = {
    ...CONVERSATION,
    pairs: [
      createTestQAPair(0, 'First question', 'First answer'),
      createTestQAPair(1, 'Second question', 'Second answer'),
      createTestQAPair(2, 'Third question', 'Third answer'),
    ],
  };

  function checkboxes(): HTMLInputElement[] {
    return Array.from(
      document.querySelectorAll<HTMLInputElement>('#qa-selection-list input[type="checkbox"]')
    );
  }

  beforeEach(() => {
    mockTabsQuery.mockReset();
    mockTabsSendMessage.mockReset();
    Object.assign(chrome, {
      tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage, create: vi.fn() },
      i18n: mockI18n(),
    });
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://claude.ai/chat/abc' }]);
    mockTabsSendMessage.mockImplementation((_tabId: number, message: { type: string }) => {
      if (message.type === 'get_conversation') {
        return Promise.resolve({ success: true, data: CONVERSATION_WITH_PAIRS });
      }
      return Promise.resolve({ success: true });
    });
  });

  it('renders one checkbox per pair, all selected by default', async () => {
    await loadPopup();
    await vi.waitFor(() => {
      expect(checkboxes()).toHaveLength(3);
    });
    expect(checkboxes().every((cb) => cb.checked)).toBe(true);
  });

  // TYPE-1 (medium): Print used to be governed only by the format gate, so
  // deselecting every pair left it enabled and printing produced a
  // metadata-only document with the print dialog opening on nothing.
  it('disables print (like export) when every pair is deselected', async () => {
    await loadPopup();
    await vi.waitFor(() => {
      expect(checkboxes()).toHaveLength(3);
    });

    const printButton = document.getElementById('print-button') as HTMLButtonElement;
    const exportButton = document.getElementById('export-button') as HTMLButtonElement;
    await vi.waitFor(() => {
      expect(printButton.disabled).toBe(false);
    });

    const toggleAll = document.getElementById('qa-selection-toggle-all') as HTMLButtonElement;
    toggleAll.click(); // deselect all
    await vi.waitFor(() => {
      expect(checkboxes().every((cb) => !cb.checked)).toBe(true);
    });
    expect(printButton.disabled).toBe(true);
    expect(exportButton.disabled).toBe(true);

    toggleAll.click(); // reselect all
    await vi.waitFor(() => {
      expect(checkboxes().every((cb) => cb.checked)).toBe(true);
    });
    expect(printButton.disabled).toBe(false);
  });

  it('select-all / select-none toggle every pair', async () => {
    await loadPopup();
    await vi.waitFor(() => {
      expect(checkboxes()).toHaveLength(3);
    });

    const toggleAll = document.getElementById('qa-selection-toggle-all') as HTMLButtonElement;
    expect(toggleAll.textContent).toBe('Deselect all');

    toggleAll.click();
    await vi.waitFor(() => {
      expect(checkboxes().every((cb) => !cb.checked)).toBe(true);
    });
    expect(toggleAll.textContent).toBe('Select all');

    toggleAll.click();
    await vi.waitFor(() => {
      expect(checkboxes().every((cb) => cb.checked)).toBe(true);
    });
    expect(toggleAll.textContent).toBe('Deselect all');
  });

  it('sends only the indices of the pairs still checked when exporting', async () => {
    await loadPopup();
    await vi.waitFor(() => {
      expect(checkboxes()).toHaveLength(3);
    });

    // Uncheck the middle pair by hand.
    checkboxes()[1]!.checked = false;
    checkboxes()[1]!.dispatchEvent(new Event('change'));

    document.getElementById('export-button')?.click();

    await vi.waitFor(() => {
      const calls = mockTabsSendMessage.mock.calls as [
        number,
        { type: string; selectedPairIds?: string[] },
      ][];
      const exportCalls = calls.filter(([, message]) => message.type === 'export_conversation');
      expect(exportCalls.length).toBeGreaterThan(0);
      expect(exportCalls.at(-1)?.[1].selectedPairIds).toEqual(['pair-0', 'pair-2']);
    });
  });

  it('sends back the language its list was made in, with an export and a print', async () => {
    const answer = mockTabsSendMessage.getMockImplementation()!;
    mockTabsSendMessage.mockImplementation(async (id: number, message: { type: string }) => {
      const response = (await answer(id, message)) as object;
      return message.type === 'get_conversation' ? { ...response, language: 'es' } : response;
    });
    await loadPopup();
    await vi.waitFor(() => {
      expect(checkboxes()).toHaveLength(3);
    });

    for (const [button, type] of [
      ['export-button', 'export_conversation'],
      ['print-button', 'print_conversation'],
    ] as const) {
      await vi.waitFor(() => {
        expect((document.getElementById(button) as HTMLButtonElement).disabled).toBe(false);
      });
      document.getElementById(button)?.click();
      await vi.waitFor(() => {
        expect(mockTabsSendMessage).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ type, listLanguage: 'es' })
        );
      });
    }
  });

  it('toggling a single checkbox off then on again leaves every pair selected', async () => {
    await loadPopup();
    await vi.waitFor(() => {
      expect(checkboxes()).toHaveLength(3);
    });

    checkboxes()[0]!.checked = false;
    checkboxes()[0]!.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(checkboxes()[0]!.checked).toBe(false);
    });

    checkboxes()[0]!.checked = true;
    checkboxes()[0]!.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(checkboxes().every((cb) => cb.checked)).toBe(true);
    });
  });
});

describe('popup Q&A pair selection accessibility (lo-adf1)', () => {
  const CONVERSATION_WITH_PAIRS = {
    ...CONVERSATION,
    pairs: [createTestQAPair(0, 'A real question', 'An answer')],
  };

  beforeEach(() => {
    mockTabsQuery.mockReset();
    mockTabsSendMessage.mockReset();
    Object.assign(chrome, {
      tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage, create: vi.fn() },
      i18n: mockI18n(),
    });
    mockTabsQuery.mockResolvedValue([{ id: 1, url: 'https://claude.ai/chat/abc' }]);
    mockTabsSendMessage.mockImplementation((_tabId: number, message: { type: string }) => {
      if (message.type === 'get_conversation') {
        return Promise.resolve({ success: true, data: CONVERSATION_WITH_PAIRS });
      }
      return Promise.resolve({ success: true });
    });
  });

  it('associates every pair checkbox with a real <label for>', async () => {
    await loadPopup();
    const checkbox = await vi.waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(
        '#qa-selection-list input[type="checkbox"]'
      );
      expect(el).not.toBeNull();
      return el!;
    });

    expect(checkbox.id).not.toBe('');
    const label = document.querySelector(`label[for="${checkbox.id}"]`);
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe('A real question');
  });

  it('gives the select-all/select-none toggle a non-empty accessible name', async () => {
    await loadPopup();
    const toggleAll = await vi.waitFor(() => {
      const el = document.getElementById('qa-selection-toggle-all');
      expect(el?.textContent).toBeTruthy();
      return el!;
    });
    expect(toggleAll.textContent).toBe('Deselect all');
  });
});
