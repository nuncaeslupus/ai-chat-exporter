/** The print page, from the chat it collects to the print dialog. */
import { readFileSync } from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrintJob } from '../../../../src/extension/print/print';
import { STORAGE_KEYS } from '../../../../src/shared/constants';
import { printDocument } from '../../../../src/extension/print/print-document';
import { createTestConversation, createTestQAPair } from '../../../utils/exporter-helpers';
import { useLocaleMessages } from '../../../utils/locale-messages';
import { connectTransfer } from '../../../utils/transfer';

useLocaleMessages();

const exportFile = vi.fn();
vi.mock('../../../../src/core/exporters', () => ({
  getExporter: () => ({ extension: 'x', mimeType: 'text/plain', export: exportFile }),
}));

const pairs = [createTestQAPair(0, 'Q', 'A')];
const job = (extra: Partial<PrintJob> = {}): PrintJob => ({
  chat: { conversation: { ...createTestConversation(pairs), title: 'My Chat' }, pairs },
  format: 'txt',
  ...extra,
});

describe('print page', () => {
  const print = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    connectTransfer();
    vi.stubGlobal('print', print);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    document.documentElement.innerHTML =
      '<head></head><body><p id="status" data-i18n="printPreparing"></p></body>';
    exportFile.mockResolvedValue({ success: true, blob: new Blob(['one < two']) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Open the page for `value`, as the background does. */
  async function open(value?: PrintJob): Promise<void> {
    const { offer } = await import('../../../../src/shared/transfer');
    // Offered in any case, so that somebody is there to say it is gone.
    const offered = offer(value ?? null);
    const id = value ? offered : 'gone';
    vi.stubGlobal('location', { search: `?tab=3&chat=${id}` });
    await import('../../../../src/extension/print/print');
  }

  it('becomes the document, named by the file name setting, and prints it', async () => {
    await open(job());
    await vi.waitFor(() => {
      expect(print).toHaveBeenCalledOnce();
    });
    expect(document.body.textContent.trim()).toBe('one < two');
    expect(document.title).toMatch(/^My-Chat_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}$/);
    // The dates went through JSON; the exporters need real ones.
    const [conversation] = exportFile.mock.calls[0] as [{ exportedAt: unknown }];
    expect(conversation.exportedAt).toBeInstanceOf(Date);
  });

  it('builds the file in the language of the setting', async () => {
    vi.spyOn(chrome.storage.local, 'get').mockResolvedValue({
      [STORAGE_KEYS.LANGUAGE_PREFERENCE]: 'de',
    } as never);
    const bundle = readFileSync('_locales/de/messages.json', 'utf-8');
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(bundle)));
    const { getRoleName } = await import('../../../../src/shared/i18n');
    let role = '';
    exportFile.mockImplementation(() => {
      role = getRoleName('user');
      return Promise.resolve({ success: true, blob: new Blob(['x']) });
    });
    await open(job());
    await vi.waitFor(() => {
      expect(print).toHaveBeenCalled();
    });
    expect(role).toBe('Benutzer');
    expect(document.documentElement.lang).toBe('de');
  });

  it('shows a warning on screen that stays off the paper', async () => {
    await open(job({ chat: { ...job().chat, warning: 'warningParserContentUnreadable' } }));
    await vi.waitFor(() => {
      expect(print).toHaveBeenCalled();
    });
    expect(document.querySelector('[data-print-note]')?.textContent).not.toBe('');
    expect(document.head.textContent).toContain('@media print');
  });

  it('opens a PDF in the viewer of the browser', async () => {
    URL.createObjectURL = vi.fn(() => 'about:blank');
    await open(job({ format: 'pdf' }));
    await vi.waitFor(() => {
      expect(document.querySelector('iframe')?.src).toBe('about:blank');
    });
    expect(document.title).toMatch(/^My-Chat_/);
  });

  it.each([
    ['the export fails', job(), { success: false, error: 'TypeError: x' }, /Print failed/i],
    ['the chat page is gone', undefined, undefined, /Print failed/i],
  ])('says so when %s', async (_, value, answer, text) => {
    if (answer) exportFile.mockResolvedValue(answer);
    await open(value);
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toMatch(text);
    });
    expect(print).not.toHaveBeenCalled();
  });
});

describe('printDocument', () => {
  it('leaves out what could load, send or redirect', async () => {
    const printed = await printDocument(
      '<!DOCTYPE html><html><head><title>Old</title><meta charset="UTF-8"><base href="https://e.com/">' +
        '<meta http-equiv="refresh" content="0;url=https://e.com"><style>p{color:red}</style></head>' +
        '<body><p>keep</p><script>alert(1)</script><iframe src="https://e.com"></iframe><form></form></body></html>',
      'html',
      'New'
    );
    expect(printed.body.innerHTML).toBe('<p>keep</p>');
    expect(printed.head.innerHTML).toBe(
      '<title>New</title><meta charset="UTF-8"><style>p{color:red}</style>'
    );
  });

  // WCAG 2.1.1 (A11Y-2): a scrollable block must be reachable by keyboard.
  it('renders Markdown, with code blocks the keyboard can reach', async () => {
    const printed = await printDocument('# Hi\n\n```js\nconst x = 1;\n```', 'md', 'T');
    expect(printed.querySelector('h1')?.textContent).toBe('Hi');
    expect(printed.querySelector('pre[tabindex="0"] > code')?.textContent).toBe('const x = 1;');
  });
});
