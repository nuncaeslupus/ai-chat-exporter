import { readFileSync } from 'fs';
import { resolve } from 'path';

type Bundle = Record<string, { message: string }>;

/** Answer `chrome.i18n` from a real `_locales` bundle, as the browser does. */
export function useLocaleMessages(locale = 'en'): void {
  const bundle = JSON.parse(
    readFileSync(resolve(__dirname, `../../_locales/${locale}/messages.json`), 'utf-8')
  ) as Bundle;
  Object.assign(chrome, {
    i18n: {
      getMessage: (key: string, values?: string | string[]) =>
        (bundle[key]?.message ?? '').replace(
          /\$([1-9])/g,
          (_, n: string) => [values ?? []].flat()[Number(n) - 1] ?? ''
        ),
      getUILanguage: () => locale.replace('_', '-'),
    },
  });
}
