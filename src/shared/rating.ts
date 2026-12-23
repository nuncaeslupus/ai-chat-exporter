/**
 * "Rate this extension" — where the review page is and when to ask.
 *
 * The ask is deliberately quiet: one line in place of the privacy note, only
 * after the user has had a few exports go through (so it never greets a first
 * run), and gone for good once they rate or dismiss it. The gear view keeps a
 * permanent Rate link for anyone who wants it later.
 */

const CHROME_STORE_ID = 'jnllafelflonllnhccgofcakopbpjahf';
export const CHROME_REVIEW_URL = `https://chromewebstore.google.com/detail/ai-chat-exporter/${CHROME_STORE_ID}/reviews`;
/** Edge Add-ons listings are addressed by the id Edge gave the extension. */
export const EDGE_LISTING_URL = 'https://microsoftedge.microsoft.com/addons/detail/';
export const FIREFOX_REVIEW_URL =
  'https://addons.mozilla.org/firefox/addon/ai-chat-exporter-and-printer/reviews/';

/** Successful exports/prints before the popup asks for a rating. */
export const RATE_PROMPT_THRESHOLD = 3;

export const RATE_PROMPT_KEY = 'rate_prompt';

export interface RatePromptState {
  exportCount: number;
  /** Set once the user rated or dismissed: never ask again. */
  done: boolean;
}

/**
 * The store this copy came from. Firefox serves extension pages from
 * `moz-extension://` (the popup's own URL). Edge installs from its own store, under
 * another id, or from the Chrome Web Store; everything else uses the Chrome Web Store.
 */
export function reviewUrl(
  extensionBaseUrl: string = location.href,
  userAgent: string = navigator.userAgent
): string {
  if (extensionBaseUrl.startsWith('moz-extension:')) return FIREFOX_REVIEW_URL;
  const id = new URL(extensionBaseUrl).host;
  return userAgent.includes('Edg/') && id !== CHROME_STORE_ID
    ? EDGE_LISTING_URL + id
    : CHROME_REVIEW_URL;
}

export function shouldShowRatePrompt(state: RatePromptState): boolean {
  return !state.done && state.exportCount >= RATE_PROMPT_THRESHOLD;
}

export async function getRatePromptState(): Promise<RatePromptState> {
  try {
    const stored: Record<string, unknown> = await chrome.storage.local.get(RATE_PROMPT_KEY);
    const raw = stored[RATE_PROMPT_KEY] as Partial<RatePromptState> | undefined;
    return {
      exportCount: typeof raw?.exportCount === 'number' ? raw.exportCount : 0,
      done: raw?.done === true,
    };
  } catch {
    // Never let the rating ask get in the way of an export.
    return { exportCount: 0, done: true };
  }
}

async function save(state: RatePromptState): Promise<void> {
  try {
    await chrome.storage.local.set({ [RATE_PROMPT_KEY]: state });
  } catch (error) {
    console.error('Failed to save rate prompt state:', error);
  }
}

/** Count one export or print that went through. */
export async function recordSuccessfulExport(): Promise<void> {
  const state = await getRatePromptState();
  if (state.done) return;
  await save({ ...state, exportCount: state.exportCount + 1 });
}

/** The user rated or closed the ask: stop asking. */
export async function finishRatePrompt(): Promise<void> {
  const state = await getRatePromptState();
  await save({ ...state, done: true });
}
