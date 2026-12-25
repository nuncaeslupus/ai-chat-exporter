/**
 * Put pictures inside the exported text.
 *
 * Claude serves a chat's pictures only to the signed-in user, and Gemini shows its generated pictures from `blob:` addresses, which stop
 * existing with the page: in a saved Markdown or HTML file they are dead links.
 */

import type { ExportFormat, Message, QAPair } from '../types';
import { loadImagesParallel } from './image-loader';

const BLOB_SRC = /(<img\b[^>]*?\ssrc=")(blob:[^"]+)(")/g;
const ANY_SRC = /(<img\b[^>]*?\ssrc=")((?:blob|https?):[^"]+)(")/g;
const REMOTE = /^(?:blob|https?):/;

/** An address as the attribute's HTML text spells it, back to the address. */
const decoded = (url: string): string => url.replaceAll('&amp;', '&');

/** PDF and Word load the pictures themselves; plain text holds none, and JSON only attached ones. */
const NEEDS_INLINE: readonly ExportFormat[] = ['md', 'html', 'json'];

/** What a format draws once another page builds the file; plain text and JSON show no picture. */
const DRAWS_PICTURES: readonly ExportFormat[] = ['md', 'html', 'pdf', 'docx'];

/**
 * `all`: the file is built in a page of the extension, where the site gives no
 * picture to a request without its session. One that cannot be read keeps its address.
 */
export async function inlineImages(
  pairs: QAPair[],
  format: ExportFormat,
  all = false
): Promise<QAPair[]> {
  const everything = all && DRAWS_PICTURES.includes(format);
  if (!everything && !NEEDS_INLINE.includes(format)) return pairs;
  const pattern = everything ? ANY_SRC : BLOB_SRC;
  const urls = new Set<string>();
  for (const { question, answer } of pairs) {
    for (const { htmlContent, metadata } of [question, answer]) {
      for (const { src } of metadata?.images ?? [])
        if (everything ? REMOTE.test(src) : src.startsWith('https://claude.ai/api/')) urls.add(src);
      if (everything) {
        for (const { kind, src } of metadata?.media ?? [])
          if (kind === 'image' && REMOTE.test(src)) urls.add(src);
      }
      if (format === 'json') continue;
      for (const match of htmlContent?.matchAll(pattern) ?? [])
        if (match[2]) urls.add(decoded(match[2]));
    }
  }
  if (urls.size === 0) return pairs;

  const images = await loadImagesParallel([...urls]);
  const inlined = (url: string): string => images.get(url)?.dataUrl ?? url;
  const inline = (message: Message): Message => ({
    ...message,
    ...(message.htmlContent !== undefined && {
      htmlContent: message.htmlContent.replace(
        pattern,
        (_, before: string, url: string, after: string) =>
          `${before}${images.get(decoded(url))?.dataUrl ?? url}${after}`
      ),
    }),
    ...(message.metadata && {
      metadata: {
        ...message.metadata,
        ...(message.metadata.images && {
          images: message.metadata.images.map((image) => ({ ...image, src: inlined(image.src) })),
        }),
        ...(message.metadata.media && {
          media: message.metadata.media.map((item) => ({ ...item, src: inlined(item.src) })),
        }),
      },
    }),
  });
  return pairs.map((pair) => ({
    ...pair,
    question: inline(pair.question),
    answer: inline(pair.answer),
  }));
}
