/**
 * Hand a chat over from a chat page to one of the extension's own pages.
 *
 * One extension message is limited to 64 MiB and a chat with pictures can pass
 * that, so the chat travels as JSON text in pieces. The page that wants it asks
 * for each piece: the browser never holds more than one in transit.
 */

/** Characters in one piece. At most 6 bytes each once escaped, so well under the limit. */
const PIECE_CHARS = 8 * 1024 * 1024;
/** An offer nobody collected (the page was closed first) is dropped after this long. */
const OFFER_LIFETIME_MS = 5 * 60_000;
const PORT_PREFIX = 'chat-transfer:';
const DATE_KEYS: readonly string[] = ['timestamp', 'exportedAt', 'createdAt'];

interface Piece {
  text: string;
  last: boolean;
}

const offers = new Map<string, string>();
let listening = false;

/** End of the piece that starts at `from`, never between the halves of an emoji. */
function pieceEnd(text: string, from: number): number {
  const end = from + PIECE_CHARS;
  const code = text.charCodeAt(end - 1);
  return end < text.length && code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

function answer(port: chrome.runtime.Port): void {
  if (!port.name.startsWith(PORT_PREFIX)) return;
  const id = port.name.slice(PORT_PREFIX.length);
  const text = offers.get(id);
  offers.delete(id);
  if (text === undefined) {
    port.disconnect();
    return;
  }
  let sent = 0;
  port.onMessage.addListener(() => {
    const end = pieceEnd(text, sent);
    port.postMessage({ text: text.slice(sent, end), last: end >= text.length } satisfies Piece);
    sent = end;
  });
}

/** In the chat page: keep `value` until an extension page collects it, once. */
export function offer(value: unknown): string {
  if (!listening) {
    chrome.runtime.onConnect.addListener(answer);
    listening = true;
  }
  const id = crypto.randomUUID();
  offers.set(id, JSON.stringify(value));
  setTimeout(() => offers.delete(id), OFFER_LIFETIME_MS);
  return id;
}

/** In an extension page: take what the chat page in `tabId` offered under `id`. */
export function collect<T>(tabId: number, id: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const port = chrome.tabs.connect(tabId, { name: PORT_PREFIX + id, frameId: 0 });
    const pieces: string[] = [];
    port.onDisconnect.addListener(() => {
      reject(new Error(chrome.runtime.lastError?.message ?? 'The chat page is gone'));
    });
    port.onMessage.addListener((piece: Piece) => {
      pieces.push(piece.text);
      if (!piece.last) {
        port.postMessage('next');
        return;
      }
      port.disconnect();
      try {
        resolve(
          JSON.parse(pieces.join(''), (key, value: unknown) =>
            DATE_KEYS.includes(key) && typeof value === 'string' ? new Date(value) : value
          ) as T
        );
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    port.postMessage('next');
  });
}
