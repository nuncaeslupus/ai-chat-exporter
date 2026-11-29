/**
 * Sanitise a print document before it is navigated to as a blob: URL.
 *
 * The blob inherits the chat provider's origin, so any script or event handler
 * that survived into it would run with that site's cookies. DOMPurify is loaded
 * by dynamic import so it stays out of the eager content bundle.
 */
export async function sanitizePrintHtml(html: string): Promise<string> {
  const { default: DOMPurify } = await import('dompurify');
  // DOMPurify drops the doctype; restore it so the print window is not in quirks mode.
  const clean = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    // Exports carry their styling in <style>; <title>/<meta charset> live in <head>.
    ADD_TAGS: ['style', 'title', 'meta'],
    ADD_ATTR: ['charset', 'lang', 'tabindex'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'form', 'foreignObject'],
    // SAFE_FOR_XML strips comments; handlers and javascript: URLs are stripped by default.
    SAFE_FOR_XML: true,
  });
  return `<!DOCTYPE html>\n${clean}`;
}
