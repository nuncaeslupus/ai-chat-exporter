/** The several-chats page itself, on the real bulk.html. All chats are invented. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import JSZip from 'jszip';
import type { RunResult } from '../../../../src/extension/bulk/run';

// Its script tag never runs: the page is set through innerHTML.
const HTML = readFileSync(resolve(__dirname, '../../../../src/extension/bulk/bulk.html'), 'utf-8');

const runExport = vi.fn();
vi.mock('../../../../src/extension/bulk/run', () => ({
  runExport: (...args: unknown[]) => runExport(...args) as unknown,
}));

const TITLES = ['Soup recipe', 'Trip to Japan', 'Trip to Porto', 'Garden plan', 'Cake recipe'];
const chats = TITLES.map((title, i) => ({
  id: `c${i}`,
  title,
  url: `https://chatgpt.com/c/c${i}`,
}));

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(selector);
  return element;
};
const titles = (): string[] =>
  [...document.querySelectorAll('.chat-title')].map((e) => e.textContent);
const box = (title: string): HTMLInputElement => {
  const row = [...document.querySelectorAll('.chat')].find(
    (chat) => chat.querySelector('.chat-title')?.textContent === title
  );
  return row!.querySelector('input')!;
};
const type = (text: string): void => {
  $<HTMLInputElement>('#search').value = text;
  $('#search').dispatchEvent(new Event('input'));
};
/** Without translations in the test, a message is its key: the number is not in it. */
const tickedTitles = (): string[] =>
  [...document.querySelectorAll('.chat')]
    .filter((row) => row.querySelector('input')?.checked)
    .map((row) => row.querySelector('.chat-title')?.textContent ?? '');

let store: Record<string, unknown>;
let listAnswer: unknown;
const savedBlobs: Blob[] = [];
const downloads: string[] = [];

async function openPage(): Promise<void> {
  document.documentElement.innerHTML = HTML.replace(/^[\s\S]*?<html[^>]*>|<\/html>\s*$/g, '');
  const dialog = $<HTMLDialogElement>('#dialog');
  dialog.showModal = () => {
    dialog.setAttribute('open', '');
  };
  dialog.close = () => {
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
  };
  vi.resetModules();
  await import('../../../../src/extension/bulk/bulk');
  await vi.waitFor(() => {
    expect(document.querySelector('.chat') ?? $('#retry:not([hidden])')).toBeTruthy();
  });
}

beforeEach(() => {
  store = {};
  listAnswer = { success: true, data: chats };
  savedBlobs.length = 0;
  downloads.length = 0;
  vi.stubGlobal('location', {
    search: '?tab=3',
    href: 'chrome-extension://abc/bulk/bulk.html?tab=3',
  });
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn((key: string) => Promise.resolve({ [key]: store[key] })),
        set: vi.fn((values: Record<string, unknown>) => {
          Object.assign(store, values);
          return Promise.resolve();
        }),
      },
      sync: { get: vi.fn().mockResolvedValue({}) },
    },
    runtime: { getURL: (path: string) => path },
    tabs: {
      get: vi.fn().mockResolvedValue({ id: 3, url: 'https://chatgpt.com/' }),
      getCurrent: vi.fn().mockResolvedValue({ id: 4 }),
      update: vi.fn().mockResolvedValue({}),
      sendMessage: vi.fn(() => Promise.resolve(listAnswer)),
    },
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push(this.download);
  });
});

// jsdom has neither of these.
URL.createObjectURL = (blob: Blob) => {
  savedBlobs.push(blob);
  return 'blob:test';
};
URL.revokeObjectURL = () => undefined;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const done = (picked: typeof chats, extra: Partial<RunResult> = {}): RunResult => ({
  files: picked.map((chat) => ({
    chat,
    file: { filename: 'Same.md', blob: new Blob([chat.title]) },
  })),
  failed: [],
  partial: [],
  stopped: false,
  ...extra,
});

describe('several-chats page', () => {
  it('lists the chats of the tab it was opened from, then comes to the front', async () => {
    await openPage();
    expect(titles()).toEqual(TITLES);
    await vi.waitFor(() => {
      expect(chrome.tabs.update).toHaveBeenLastCalledWith(4, { active: true });
    });
  });

  it('keeps ticks from one search to the next', async () => {
    await openPage();
    type('trip');
    expect(titles()).toEqual(['Trip to Japan', 'Trip to Porto']);
    $('#select-all').click();
    type('soup');
    box('Soup recipe').click();
    type('');
    expect(tickedTitles()).toEqual(['Soup recipe', 'Trip to Japan', 'Trip to Porto']);
  });

  it('reviews only the ticked chats, and an unticked one stays in view', async () => {
    await openPage();
    box('Garden plan').click();
    box('Cake recipe').click();
    $('#review').click();
    expect(titles()).toEqual(['Garden plan', 'Cake recipe']);
    box('Garden plan').click();
    expect(titles()).toEqual(['Garden plan', 'Cake recipe']);
    expect(tickedTitles()).toEqual(['Cake recipe']);
  });

  it('ticks a range with shift', async () => {
    await openPage();
    box('Trip to Japan').click();
    box('Garden plan').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
    expect(tickedTitles()).toEqual(['Trip to Japan', 'Trip to Porto', 'Garden plan']);
  });

  it('brings the ticks back after Clear', async () => {
    await openPage();
    box('Soup recipe').click();
    $('#clear').click();
    expect(tickedTitles()).toEqual([]);
    $('#clear').click();
    expect(tickedTitles()).toEqual(['Soup recipe']);
  });

  it('puts every file in one ZIP with the typed name, and remembers the chats', async () => {
    runExport.mockImplementation((picked: typeof chats) => Promise.resolve(done(picked)));
    await openPage();
    box('Cake recipe').click();
    box('Soup recipe').click();
    $<HTMLInputElement>('#zip-name').value = 'My food';
    $<HTMLInputElement>('input[value="md"]').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect(downloads).toHaveLength(1);
    });

    expect(downloads[0]).toMatch(/^My food_\d{4}-\d\d-\d\d_\d\d-\d\d\.zip$/);
    // List order, whatever order they were ticked in.
    expect(runExport.mock.calls[0]!.slice(0, 2)).toMatchObject([[chats[0], chats[4]], 'md']);
    const reader = new FileReader();
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      reader.onload = () => {
        resolve(reader.result as ArrayBuffer);
      };
      reader.readAsArrayBuffer(savedBlobs[0]!);
    });
    const zip = await JSZip.loadAsync(bytes);
    expect(Object.keys(zip.files)).toEqual(['Same.md', 'Same (2).md']);
    expect(await zip.file('Same (2).md')!.async('string')).toBe('Cake recipe');

    await vi.waitFor(() => {
      expect(store.exported_chats).toEqual(['chatgpt:c0', 'chatgpt:c4']);
    });
    $('#only-new').click();
    expect(titles()).toEqual(['Trip to Japan', 'Trip to Porto', 'Garden plan']);
  });

  it('asks for a rating after a clean ZIP, and the close button still works', async () => {
    store.rate_prompt = { exportCount: 1, done: false };
    runExport.mockResolvedValue(done([chats[0]!]));
    await openPage();
    expect($('#rate-line').hidden).toBe(true);
    box('Soup recipe').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect($('#rate-line').hidden).toBe(false);
    });
    expect($<HTMLAnchorElement>('#rate-link').href).toContain('/reviews');
    $('#rate-dismiss').click();
    expect($('#rate-line').hidden).toBe(true);
    await vi.waitFor(() => {
      expect(store.rate_prompt).toHaveProperty('snoozedUntil');
      expect(store.rate_prompt).toHaveProperty('done', false);
    });
  });

  it.each<[string, Partial<RunResult>]>([
    ['failed', { failed: [{ chat: chats[1]!, reason: 'errorX' }] }],
    ['came out partial', { partial: [chats[0]!] }],
  ])('does not ask for a rating when a chat %s', async (_, extra) => {
    store.rate_prompt = { exportCount: 5, done: false };
    runExport.mockResolvedValue(done([chats[0]!], extra));
    await openPage();
    box('Soup recipe').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect(downloads).toHaveLength(1);
      expect($('#dialog').hasAttribute('open')).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect($('#rate-line').hidden).toBe(true);
    expect(store.rate_prompt).toMatchObject({ exportCount: 5 });
  });

  it('offers what is ready after Stop instead of saving it unasked', async () => {
    runExport.mockResolvedValue(done([chats[0]!], { stopped: true }));
    await openPage();
    $('#select-all').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect($('#dialog-title').textContent).toBe('bulkStopped');
    });
    expect(downloads).toEqual([]);
    $('#dialog-buttons .primary').click();
    await vi.waitFor(() => {
      expect(downloads).toHaveLength(1);
    });
  });

  it('names the chats that failed and can select them again', async () => {
    runExport.mockResolvedValue(
      done([chats[0]!], { failed: [{ chat: chats[1]!, reason: 'errorNoConversationParsed' }] })
    );
    await openPage();
    $('#select-all').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect($('#dialog-title').textContent).toBe('bulkDone');
    });
    expect($('#dialog-lists').textContent).toContain('Trip to Japan');
    $('#dialog-buttons .link').click();
    expect(tickedTitles()).toEqual(['Trip to Japan']);
  });

  it('keeps finished files until they are saved or refused', async () => {
    runExport.mockResolvedValue(
      done([chats[0]!], { stopped: true, failed: [{ chat: chats[1]!, reason: 'network down' }] })
    );
    await openPage();
    $('#select-all').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect($('#dialog-title').textContent).toBe('bulkStopped');
    });
    const buttons = (): (string | null)[] =>
      [...document.querySelectorAll('#dialog-buttons button')].map((b) => b.textContent);
    // No "Select the failed ones" yet: it would drop the finished file.
    expect(buttons()).toEqual(['bulkDontSave', 'bulkSaveReady']);
    // A browser's own message is not shown.
    expect($('#dialog-lists li').textContent).toBe('Trip to Japan');

    const escape = new Event('cancel', { cancelable: true });
    $('#dialog').dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    $<HTMLDialogElement>('#dialog').close();
    expect($('#dialog').hasAttribute('open')).toBe(true);
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);

    $('#dialog-buttons .primary').click();
    await vi.waitFor(() => {
      expect(buttons()).toEqual(['bulkSelectFailed', 'bulkClose']);
    });
    expect(downloads).toHaveLength(1);
    $('#dialog-buttons .primary').click();
    expect($('#dialog').hasAttribute('open')).toBe(false);
  });

  it('offers the files again when the ZIP cannot be made', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(JSZip.prototype, 'generateAsync').mockRejectedValueOnce(
      new RangeError('Array buffer allocation failed')
    );
    runExport.mockResolvedValue(done([chats[0]!]));
    await openPage();
    box('Soup recipe').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect($('#dialog-text').textContent).toBe('bulkSaveFailed');
    });
    expect(downloads).toEqual([]);
    expect(store.exported_chats).toBeUndefined();
    $('#dialog-buttons .primary').click();
    await vi.waitFor(() => {
      expect($('#dialog-title').textContent).toBe('bulkDone');
    });
    expect(downloads).toHaveLength(1);
  });

  it('guards the page while the ZIP is being made', async () => {
    let finish: (blob: Blob) => void = () => undefined;
    const zipping = vi.spyOn(JSZip.prototype, 'generateAsync').mockReturnValueOnce(
      new Promise<Blob>((resolve) => {
        finish = resolve;
      })
    );
    runExport.mockResolvedValue(done([chats[0]!]));
    await openPage();
    box('Soup recipe').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect(zipping).toHaveBeenCalled();
    });
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    finish(new Blob(['zip']));
    await vi.waitFor(() => {
      expect($('#dialog-title').textContent).toBe('bulkDone');
    });
  });

  it('says so when the run itself breaks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    runExport.mockRejectedValue(new Error('no tab'));
    await openPage();
    box('Soup recipe').click();
    $('#export').click();
    await vi.waitFor(() => {
      expect($('#dialog-lists').textContent).toContain('Soup recipe');
    });
    expect(downloads).toEqual([]);
  });

  it('explains an empty list and tries again', async () => {
    listAnswer = { success: true, data: [] };
    await openPage();
    expect($('#empty-text').textContent).toBe('bulkListFailed');
    listAnswer = { success: true, data: chats };
    $('#retry').click();
    await vi.waitFor(() => {
      expect(titles()).toEqual(TITLES);
    });
  });
});
