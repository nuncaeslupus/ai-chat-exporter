/**
 * Put pictures inside the exported text.
 *
 * Gemini shows its generated pictures from `blob:` addresses, which stop
 * existing with the page: in a saved Markdown or HTML file they are dead links.
 */

import type { ExportFormat, QAPair } from '../types';
import { loadImagesParallel } from './image-loader';

const BLOB_SRC = /(<img\b[^>]*?\ssrc=")(blob:[^"]+)(")/g;

/** PDF and Word load the pictures themselves; plain text and JSON hold none. */
const NEEDS_INLINE: readonly ExportFormat[] = ['md', 'html'];

export async function inlineBlobImages(pairs: QAPair[], format: ExportFormat): Promise<QAPair[]> {
  if (!NEEDS_INLINE.includes(format)) return pairs;
  const urls = new Set<string>();
  for (const { question, answer } of pairs) {
    for (const { htmlContent } of [question, answer]) {
      for (const match of htmlContent?.matchAll(BLOB_SRC) ?? []) if (match[2]) urls.add(match[2]);
    }
  }
  if (urls.size === 0) return pairs;

  const images = await loadImagesParallel([...urls]);
  const inline = <T extends { htmlContent?: string | undefined }>(message: T): T =>
    message.htmlContent === undefined
      ? message
      : {
          ...message,
          htmlContent: message.htmlContent.replace(
            BLOB_SRC,
            (_, before: string, url: string, after: string) =>
              `${before}${images.get(url)?.dataUrl ?? url}${after}`
          ),
        };
  return pairs.map((pair) => ({
    ...pair,
    question: inline(pair.question),
    answer: inline(pair.answer),
  }));
}
