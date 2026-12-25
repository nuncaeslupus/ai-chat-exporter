/** A chat page and an extension page in one process, joined as the browser joins them. */
import { vi } from 'vitest';

type Listener = (...args: never[]) => void;

function event() {
  const all: Listener[] = [];
  return {
    addListener: (listener: Listener) => all.push(listener),
    // Like the browser: later, and as JSON.
    emit: (...args: unknown[]) => {
      const copy = JSON.stringify(args);
      queueMicrotask(() => {
        for (const listener of all) listener(...(JSON.parse(copy) as never[]));
      });
    },
    call: (value: unknown) => {
      for (const listener of all) (listener as (value: unknown) => void)(value);
    },
  };
}

/** Returns the message sizes seen, page-bound. */
export function connectTransfer(): number[] {
  const onConnect = event();
  const sizes: number[] = [];
  Object.assign(chrome.runtime, { onConnect });
  Object.assign(chrome, {
    tabs: {
      ...(chrome as { tabs?: object }).tabs,
      connect: vi.fn((_tab: number, { name }: { name: string }) => {
        const [toPage, toChat, pageGone, chatGone] = [event(), event(), event(), event()];
        onConnect.call({
          name,
          onMessage: toChat,
          onDisconnect: chatGone,
          postMessage: (piece: { text: string }) => {
            sizes.push(piece.text.length);
            toPage.emit(piece);
          },
          disconnect: () => {
            pageGone.emit();
          },
        });
        return {
          onMessage: toPage,
          onDisconnect: pageGone,
          postMessage: toChat.emit,
          disconnect: chatGone.emit,
        };
      }),
    },
  });
  return sizes;
}
