/**
 * The print page: it takes a chat from the chat's tab, builds the document and
 * opens the print dialog. Being the extension's own page, nothing in the
 * document can reach the chat site, and no popup blocker stands in its way.
 *
 * Opened by the background as `print.html?tab=<id>&chat=<transfer id>`.
 */

import type { ExportFormat } from '../../core/types';
import { EXTENSION_NAME } from '../../shared/constants';
import { applyLanguagePreference, getMessage, getUILanguage } from '../../shared/i18n';
import { localizeHtmlPage } from '../../shared/localize-page';
import { StorageService } from '../../shared/storage';
import { collect } from '../../shared/transfer';
import { buildFile, type ReadChat } from '../build-file';
import { printDocument } from './print-document';

export interface PrintJob {
  chat: ReadChat;
  format: ExportFormat;
}

/** Print without the pictures that have not loaded after this long. */
const PICTURES_TIMEOUT_MS = 10_000;

/** A line for the reader of the screen, left out of the paper. */
function showNote(text: string): void {
  const note = document.createElement('p');
  note.setAttribute('role', 'status');
  note.textContent = text;
  note.style.cssText =
    'margin:0;padding:12px 16px;background:#fef3c7;color:#451a03;font:14px sans-serif';
  const style = document.createElement('style');
  style.textContent = '@media print { [data-print-note] { display: none !important } }';
  note.dataset.printNote = '';
  document.head.append(style);
  document.body.prepend(note);
}

function picturesLoaded(): Promise<unknown> {
  const loads = [...document.images]
    .filter((image) => !image.complete)
    .map(
      (image) =>
        new Promise((resolve) => {
          image.addEventListener('load', resolve);
          image.addEventListener('error', resolve);
        })
    );
  return Promise.race([
    Promise.all(loads),
    new Promise((resolve) => setTimeout(resolve, PICTURES_TIMEOUT_MS)),
  ]);
}

/** A PDF is a printable document already: the browser's own viewer shows and prints it. */
function printPdf(blob: Blob, title: string): Promise<void> {
  document.title = title;
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
  return new Promise((resolve) => {
    frame.addEventListener('load', () => {
      try {
        frame.contentWindow?.print();
      } catch (error) {
        // The viewer may refuse to be driven; its own print button still works.
        console.warn(`[${EXTENSION_NAME}] The PDF viewer did not open the dialog:`, error);
      }
      resolve();
    });
    frame.src = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
    document.body.replaceChildren(frame);
  });
}

async function print(): Promise<void> {
  await applyLanguagePreference(await StorageService.getLanguagePreference());
  document.documentElement.lang = getUILanguage();
  localizeHtmlPage();

  const query = new URLSearchParams(location.search);
  const { chat, format } = await collect<PrintJob>(
    Number(query.get('tab')),
    query.get('chat') ?? ''
  );
  const { blob, stem, warning } = await buildFile(chat, format, 'statusPrintFailed');
  if (format === 'pdf') {
    await printPdf(blob, stem);
    return;
  }
  const printed = await printDocument(await blob.text(), format, stem);
  document.replaceChild(document.adoptNode(printed.documentElement), document.documentElement);
  if (warning) showNote(getMessage(warning));
  await picturesLoaded();
  window.print();
}

print().catch((error: unknown) => {
  console.error(`[${EXTENSION_NAME}] Print failed:`, error);
  const status = document.getElementById('status');
  // Either a key of ERROR_KEYS or a raw text that says nothing to the user.
  const known = error instanceof Error ? getMessage(error.message) : '';
  if (!status) return;
  status.setAttribute('role', 'alert');
  status.textContent =
    error instanceof Error && known && known !== error.message
      ? known
      : getMessage('statusPrintFailed');
});
