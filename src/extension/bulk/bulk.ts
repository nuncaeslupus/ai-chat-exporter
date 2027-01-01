/**
 * The "Export several chats" page: pick chats from the site's list, get a ZIP.
 *
 * Opened behind the chat tab by the popup (`bulk.html?tab=<id>`). It asks that
 * tab for its chat list, comes to the front with the result, and later drives
 * the export run (`run.ts`).
 */

import JSZip from 'jszip';
import type { ExportFormat } from '../../core/types';
import type { MessageResponse } from '../../shared/messages';
import { FALLBACK_EXPORT_FORMAT, MESSAGE_TYPES } from '../../shared/constants';
import {
  applyLanguagePreference,
  getMessage,
  getMessageWithValues,
  getPlatformName,
  getUILanguage,
} from '../../shared/i18n';
import type { ChatListItem } from '../../shared/bulk';
import { platformForUrl } from '../../shared/sites';
import { localizeHtmlPage } from '../../shared/localize-page';
import { StorageService } from '../../shared/storage';
import { sendTabMessage } from '../../shared/tab-messaging';
import {
  dismissRatePrompt,
  finishRatePrompt,
  getRatePromptState,
  recordSuccessfulExport,
  reviewUrl,
  shouldShowRatePrompt,
} from '../../shared/rating';
import { runExport, type RunResult } from './run';
import { matchesSearch, uniqueName, zipName, zipSuffix, type Chat } from './selection';

/** In the popup's order. */
const FORMAT_NAME_KEYS: Record<ExportFormat, string> = {
  pdf: 'formatNamePDF',
  docx: 'formatNameDOCX',
  md: 'formatNameMD',
  html: 'formatNameHTML',
  txt: 'formatNameTXT',
  json: 'formatNameJSON',
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}

function make(tag: string, className: string, text = ''): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

const search = byId<HTMLInputElement>('search');
const onlyNew = byId<HTMLInputElement>('only-new');
const selectAll = byId<HTMLInputElement>('select-all');
const list = byId('list');
const review = byId<HTMLButtonElement>('review');
const clear = byId<HTMLButtonElement>('clear');
const zipInput = byId<HTMLInputElement>('zip-name');
const exportButton = byId<HTMLButtonElement>('export');
const dialog = byId<HTMLDialogElement>('dialog');

let platform: string | null = null;
let chats: Chat[] = [];
let shown: Chat[] = [];
let selected = new Set<string>();
/** While reviewing: the chats on show, so an unticked one can be ticked back. */
let reviewing: Set<string> | null = null;
/** What "Clear" removed, until the next change. */
let cleared: Set<string> | null = null;
let lastClicked: string | null = null;
let format: ExportFormat = FALLBACK_EXPORT_FORMAT;
let running = false;
/** Finished files that exist only in this page until they are saved. */
let unsaved = false;

const rateCard = byId('rate-line');
const rateLink = byId<HTMLAnchorElement>('rate-link');
rateLink.href = reviewUrl();
rateLink.addEventListener('click', () => {
  rateCard.hidden = true;
  void finishRatePrompt();
});
byId('rate-dismiss').addEventListener('click', () => {
  rateCard.hidden = true;
  void dismissRatePrompt();
});

const defaultName = (): string =>
  getMessage('bulkDefaultName', platform ? getPlatformName(platform) : '');

function renderList(): void {
  shown = chats.filter(
    (chat) =>
      (!reviewing || reviewing.has(chat.id)) &&
      (!onlyNew.checked || !chat.exportedBefore) &&
      matchesSearch(chat.title, search.value)
  );
  list.replaceChildren(
    ...shown.map((chat) => {
      const row = make('label', 'chat');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.id = chat.id;
      box.checked = selected.has(chat.id);
      row.append(box, make('span', 'chat-title', chat.title));
      if (chat.exportedBefore) {
        row.append(make('span', 'chat-badge', getMessage('bulkExportedBefore')));
      }
      return row;
    })
  );
  byId('empty').hidden = shown.length > 0;
  if (chats.length > 0) byId('empty-text').textContent = getMessage('bulkNoResults');
  renderBar();
}

function renderBar(): void {
  const ticked = shown.filter((chat) => selected.has(chat.id)).length;
  selectAll.checked = shown.length > 0 && ticked === shown.length;
  selectAll.indeterminate = ticked > 0 && ticked < shown.length;
  selectAll.disabled = shown.length === 0;
  byId('select-all-label').textContent = getMessageWithValues('bulkSelectAll', shown.length);
  byId('count').textContent = getMessageWithValues('bulkSelected', selected.size);
  review.textContent = getMessage(reviewing ? 'bulkBack' : 'bulkReview');
  review.disabled = !reviewing && selected.size === 0;
  clear.textContent = getMessage(cleared ? 'bulkUndo' : 'bulkClear');
  clear.disabled = !cleared && selected.size === 0;
  exportButton.disabled = selected.size === 0;
}

function tick(ids: string[], on: boolean): void {
  for (const id of ids) {
    if (on) selected.add(id);
    else selected.delete(id);
  }
  cleared = null;
  for (const box of list.querySelectorAll<HTMLInputElement>('input')) {
    box.checked = selected.has(box.dataset.id ?? '');
  }
  renderBar();
}

function openDialog(
  title: string,
  text: string,
  buttons: { label: string; primary?: boolean; onClick: () => void }[],
  progress?: { value: number; max: number }
): void {
  byId('dialog-title').textContent = title;
  byId('dialog-text').textContent = text;
  byId('dialog-lists').replaceChildren();
  rateCard.hidden = true;
  const bar = byId<HTMLProgressElement>('dialog-progress');
  bar.hidden = !progress;
  if (progress) {
    bar.max = progress.max;
    bar.value = progress.value;
  }
  byId('dialog-buttons').replaceChildren(
    ...buttons.map(({ label, primary, onClick }) => {
      const button = make('button', primary ? 'primary' : 'link', label) as HTMLButtonElement;
      button.type = 'button';
      button.addEventListener('click', onClick);
      return button;
    })
  );
  if (!dialog.open) dialog.showModal();
}

function addDialogList(heading: string, items: string[]): void {
  if (items.length === 0) return;
  const rows = make('ul', '');
  rows.append(...items.map((item) => make('li', '', item)));
  byId('dialog-lists').append(make('h3', '', heading), rows);
}

/** Only a run with nothing missing is a moment to ask for a rating. */
async function offerRating(result: RunResult): Promise<void> {
  if (result.stopped || result.failed.length > 0 || result.partial.length > 0) return;
  await recordSuccessfulExport();
  rateCard.hidden = !shouldShowRatePrompt(await getRatePromptState());
}

/** Save the finished files; if that fails they stay here for another try. */
async function saveZip(result: RunResult): Promise<void> {
  running = true;
  unsaved = true;
  for (const button of byId('dialog-buttons').querySelectorAll('button')) {
    button.disabled = true;
  }
  try {
    const savedAs = await downloadZip(result);
    unsaved = false;
    const saved = new Set(result.files.map(({ chat }) => chat.id));
    for (const chat of chats) chat.exportedBefore ||= saved.has(chat.id);
    await StorageService.addExportedChats([...saved].map((id) => `${platform ?? ''}:${id}`));
    showResult(result, savedAs);
    void offerRating(result);
  } catch (error) {
    console.error('Could not save the ZIP:', error);
    showResult(result, undefined, getMessage('bulkSaveFailed'));
  } finally {
    running = false;
  }
}

/** Returns the name it was saved under. */
async function downloadZip(result: RunResult): Promise<string> {
  const zip = new JSZip();
  const taken = new Set<string>();
  for (const { file } of result.files) {
    zip.file(uniqueName(file.filename, taken), file.blob);
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = zipName(zipInput.value, defaultName(), new Date());
  link.click();
  // Long enough for the browser to have started reading a very large file.
  setTimeout(() => {
    URL.revokeObjectURL(link.href);
  }, 60_000);
  return link.download;
}

/** `savedAs` is missing while the finished files still wait for "Save what's ready". */
function showResult(result: RunResult, savedAs?: string, problem = ''): void {
  unsaved = savedAs === undefined && result.files.length > 0;
  const close = {
    label: getMessage(unsaved ? 'bulkDontSave' : 'bulkClose'),
    primary: !unsaved,
    onClick: () => {
      unsaved = false;
      dialog.close();
    },
  };
  const buttons = [close];
  // Not before the files are saved: it closes the only place that holds them.
  if (result.failed.length > 0 && !unsaved) {
    buttons.unshift({
      label: getMessage('bulkSelectFailed'),
      primary: false,
      onClick: () => {
        selected = new Set(result.failed.map(({ chat }) => chat.id));
        reviewing = new Set(selected);
        cleared = null;
        search.value = '';
        onlyNew.checked = false;
        dialog.close();
      },
    });
  }
  if (unsaved) {
    buttons.push({
      label: getMessage('bulkSaveReady'),
      primary: true,
      onClick: () => void saveZip(result),
    });
  }
  openDialog(
    savedAs === undefined
      ? getMessageWithValues('bulkStopped', result.files.length)
      : getMessageWithValues('bulkDone', result.files.length),
    savedAs ?? problem,
    buttons
  );
  addDialogList(
    getMessageWithValues('bulkFailed', result.failed.length),
    result.failed.map(({ chat, reason }) => {
      // Known reasons are locale keys. Anything else is a browser message in
      // English, which comes back unchanged and is no use to the reader.
      const text = getMessage(reason);
      if (text !== reason) return `${chat.title}: ${text}`;
      console.error(`Could not export "${chat.id}":`, reason);
      return chat.title;
    })
  );
  addDialogList(
    getMessageWithValues('bulkPartial', result.partial.length),
    result.partial.map((chat) => chat.title)
  );
  byId('dialog-title').focus();
}

async function activateThisTab(): Promise<void> {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { active: true });
}

async function startExport(): Promise<void> {
  if (running) return;
  running = true;
  // In the list's order, not the order they were ticked in.
  const picked = chats.filter((chat) => selected.has(chat.id));
  await StorageService.setLastExportFormat(format);
  let result: RunResult;
  try {
    result = await runExport(picked, format, (position, chat, tabId) => {
      openDialog(
        getMessageWithValues('bulkExporting', position, picked.length),
        `${chat.title}. ${getMessage('bulkRunning')}`,
        [
          {
            label: getMessage('bulkGoToTab'),
            primary: true,
            onClick: () => void chrome.tabs.update(tabId, { active: true }),
          },
        ],
        { value: position - 1, max: picked.length }
      );
    });
  } catch (error) {
    console.error('Export of several chats failed:', error);
    const reason = error instanceof Error ? error.message : String(error);
    result = {
      files: [],
      failed: picked.map((chat) => ({ chat, reason })),
      partial: [],
      stopped: true,
    };
  }
  await activateThisTab().catch(() => undefined);
  if (result.stopped || result.files.length === 0) {
    running = false;
    showResult(result);
  } else {
    await saveZip(result);
  }
}

async function loadChats(): Promise<void> {
  byId('retry').hidden = true;
  byId('empty').hidden = false;
  byId('empty-text').textContent = `${getMessage('bulkListing', '')} ${getMessage('bulkListHint')}`;
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  let found: ChatListItem[] = [];
  try {
    const tab = await chrome.tabs.get(tabId);
    platform = platformForUrl(tab.url);
    if (platform) {
      byId('site').textContent = getPlatformName(platform);
      zipInput.placeholder = defaultName();
      // The list only loads while the chat tab is in front ("Try again").
      await chrome.tabs.update(tabId, { active: true });
      const answer = await sendTabMessage<MessageResponse<ChatListItem[]> | undefined>(tabId, {
        type: MESSAGE_TYPES.LIST_CHATS,
      });
      if (answer.ok) found = answer.response?.data ?? [];
      else console.error('Could not read the chat list:', answer.error);
    }
  } catch (error) {
    console.error('Could not read the chat list:', error);
  }
  const exported = await StorageService.getExportedChats();
  chats = found.map((chat) => ({
    ...chat,
    exportedBefore: exported.has(`${platform ?? ''}:${chat.id}`),
  }));
  renderList();
  if (chats.length === 0) {
    byId('empty-text').textContent = getMessage('bulkListFailed');
    byId('retry').hidden = false;
  }
  await activateThisTab();
  if (chats.length > 0) search.focus();
}

function renderFormats(): void {
  byId('formats').replaceChildren(
    ...(Object.entries(FORMAT_NAME_KEYS) as [ExportFormat, string][]).map(([value, key]) => {
      const tile = make('label', 'format');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'format';
      input.value = value;
      input.checked = value === format;
      const icon = document.createElement('img');
      icon.src = `../assets/icons/${value}-icon.svg`;
      icon.alt = '';
      tile.append(input, icon, make('span', '', getMessage(key)));
      return tile;
    })
  );
}

function listen(): void {
  const scrollUp = (): void => {
    renderList();
    byId('main').scrollTop = 0;
  };
  search.addEventListener('input', scrollUp);
  onlyNew.addEventListener('change', scrollUp);
  selectAll.addEventListener('change', () => {
    tick(
      shown.map((chat) => chat.id),
      selectAll.checked
    );
  });
  list.addEventListener('click', (event) => {
    const box = event.target;
    if (!(box instanceof HTMLInputElement)) return;
    const id = box.dataset.id ?? '';
    const at = shown.findIndex((chat) => chat.id === id);
    const from = event.shiftKey ? shown.findIndex((chat) => chat.id === lastClicked) : -1;
    const range = from < 0 ? [at, at] : [Math.min(from, at), Math.max(from, at)];
    tick(
      shown.slice(range[0], (range[1] ?? at) + 1).map((chat) => chat.id),
      box.checked
    );
    lastClicked = id;
  });
  review.addEventListener('click', () => {
    reviewing = reviewing ? null : new Set(selected);
    search.value = '';
    onlyNew.checked = false;
    scrollUp();
  });
  clear.addEventListener('click', () => {
    [selected, cleared] = cleared ? [cleared, null] : [new Set(), selected];
    renderList();
  });
  byId('formats').addEventListener('change', (event) => {
    format = (event.target as HTMLInputElement).value as ExportFormat;
  });
  exportButton.addEventListener('click', () => void startExport());
  byId('retry').addEventListener('click', () => void loadChats());
  // Escape must not hide a run that is still going, nor drop unsaved files.
  dialog.addEventListener('cancel', (event) => {
    if (running || unsaved) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    // Chrome closes it on a second Escape whatever "cancel" says.
    if (running || unsaved) dialog.showModal();
    else renderList();
  });
  window.addEventListener('beforeunload', (event) => {
    if (running || unsaved) event.preventDefault();
  });
  const showSuffix = (): void => {
    byId('zip-suffix').textContent = zipSuffix(new Date());
  };
  showSuffix();
  setInterval(showSuffix, 10_000);
}

async function initialize(): Promise<void> {
  document.documentElement.dataset.theme = await StorageService.getThemePreference();
  await applyLanguagePreference(await StorageService.getLanguagePreference());
  document.documentElement.lang = getUILanguage();
  localizeHtmlPage();
  document.title = getMessage('bulkTitle');
  format = (await StorageService.getLastExportFormat()) ?? format;
  renderFormats();
  renderBar();
  listen();
  await loadChats();
}

void initialize();
