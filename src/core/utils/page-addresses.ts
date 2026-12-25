import type { Message, QAPair } from '../types';

/** The address of a link or picture, as the sanitised HTML of a message spells it. */
const ADDRESS = /(<(?:a|img|video|audio|source)\b[^>]*?\s(?:href|src)=")([^"]*)(")/g;
const HAS_SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * Write out the addresses that count from the page (`/docs`, `#part`). In any
 * other page the browser would complete them with that page's own address.
 */
export function withPageAddresses(pairs: QAPair[], page: string): QAPair[] {
  const complete = (address: string): string => {
    if (!address || HAS_SCHEME.test(address)) return address;
    try {
      return new URL(address.replaceAll('&amp;', '&'), page).href.replaceAll('&', '&amp;');
    } catch {
      return address;
    }
  };
  const inMessage = (message: Message): Message =>
    message.htmlContent === undefined
      ? message
      : {
          ...message,
          htmlContent: message.htmlContent.replace(
            ADDRESS,
            (_, before: string, address: string, after: string) =>
              `${before}${complete(address)}${after}`
          ),
        };
  return pairs.map((pair) => ({
    ...pair,
    question: inMessage(pair.question),
    answer: inMessage(pair.answer),
  }));
}
