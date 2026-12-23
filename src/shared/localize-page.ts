import { getMessage } from './i18n';

/**
 * Replace all elements with data-i18n attribute with their translated text.
 *
 * `data-i18n-label` is the icon-only variant: those buttons have no text node
 * to translate, so the string becomes their accessible name and tooltip.
 */
export function localizeHtmlPage(): void {
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    const key = element.getAttribute('data-i18n');
    if (key) {
      element.textContent = getMessage(key);
    }
  });

  document.querySelectorAll('[data-i18n-label]').forEach((element) => {
    const key = element.getAttribute('data-i18n-label');
    if (key) {
      const message = getMessage(key);
      element.setAttribute('aria-label', message);
      element.setAttribute('title', message);
    }
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach((element) => {
    const key = element.getAttribute('data-i18n-placeholder');
    if (key) element.setAttribute('placeholder', getMessage(key));
  });
}
