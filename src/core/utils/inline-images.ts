/**
 * Put pictures inside the exported text.
 *
 * Claude serves a chat's pictures only to the signed-in user, and Gemini shows its generated pictures from `blob:` addresses, which stop
 * existing with the page: in a saved Markdown or HTML file they are dead links.
 */

import type { ExportFormat, Message, QAPair } from '../types';
import { loadImagesParallel } from './image-loader';

const BLOB_SRC = /(<img\b[^>]*?\ssrc=")(blob:[^"]+)(")/g;

/** PDF and Word load the pictures themselves; plain text holds none, and JSON only attached ones. */
const NEEDS_INLINE: readonly ExportFormat[] = ['md', 'html', 'json'];

export async function inlineImages(pairs: QAPair[], format: ExportFormat): Promise<QAPair[]> {
  if (!NEEDS_INLINE.includes(format)) return pairs;
  const urls = new Set<string>();
  for (const { question, answer } of pairs) {
    for (const { htmlContent, metadata } of [question, answer]) {
      for (const { src } of metadata?.images ?? [])
        if (src.startsWith('https://claude.ai/api/')) urls.add(src);
      if (format === 'json') continue;
      for (const match of htmlContent?.matchAll(BLOB_SRC) ?? []) if (match[2]) urls.add(match[2]);
    }
  }
  if (urls.size === 0) return pairs;

  const images = await loadImagesParallel([...urls]);
  const inlined = (url: string): string => images.get(url)?.dataUrl ?? url;
  const inline = (message: Message): Message => ({
    ...message,
    ...(message.htmlContent !== undefined && {
      htmlContent: message.htmlContent.replace(
        BLOB_SRC,
        (_, before: string, url: string, after: string) => `${before}${inlined(url)}${after}`
      ),
    }),
    ...(message.metadata?.images && {
      metadata: {
        ...message.metadata,
        images: message.metadata.images.map((image) => ({ ...image, src: inlined(image.src) })),
      },
    }),
  });
  return pairs.map((pair) => ({
    ...pair,
    question: inline(pair.question),
    answer: inline(pair.answer),
  }));
}
