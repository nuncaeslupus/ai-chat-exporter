/**
 * Drop tracking parameters (`utm_*`, e.g. ChatGPT's `?utm_source=chatgpt.com`)
 * from a link before it is exported. Anything that is not a parseable
 * absolute URL is returned unchanged.
 */
export function stripTracking(url: string): string {
  if (!/[?&]utm_/i.test(url)) return url;
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^utm_/i.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString().replace(/\?(?=#|$)/, '');
  } catch {
    return url;
  }
}
