import { getMessage } from '../../shared/i18n';

/** `[Image: a cat]`, where a format cannot show the picture itself. */
export function imageNote(alt?: string): string {
  const label = getMessage('artifactTypeImage');
  return alt ? `[${label}: ${alt}]` : `[${label}]`;
}

/** The text of a question that is only pictures. */
export function uploadedImagesNote(images: { alt?: string | undefined }[]): string {
  const names = images.map((image) => image.alt || getMessage('artifactTypeImage')).join(', ');
  return `[${getMessage('uploadedImages', names)}]`;
}
