import { resolve } from 'path';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'fs';
import type { Plugin } from 'vite';

const rootDir = resolve(__dirname, '..');
const srcDir = resolve(rootDir, 'src');

function deepMerge<T extends Record<string, unknown>>(target: T, source: Partial<T>): T {
  const result = { ...target } as T;
  for (const key in source) {
    const sourceValue = source[key];
    const targetValue = target[key];
    if (
      sourceValue &&
      typeof sourceValue === 'object' &&
      !Array.isArray(sourceValue) &&
      targetValue &&
      typeof targetValue === 'object'
    ) {
      (result as Record<string, unknown>)[key] = deepMerge(
        targetValue as Record<string, unknown>,
        sourceValue as Record<string, unknown>
      );
    } else if (sourceValue !== undefined) {
      (result as Record<string, unknown>)[key] = sourceValue;
    }
  }
  return result;
}

/**
 * Shared manifest/asset-copy plugin for the chrome and firefox vite configs.
 * The two browsers differ only in outDir and which manifest overlay they
 * read (manifests/manifest.<browser>.json); everything else — the base
 * manifest merge, popup/content asset copy, locales copy — is identical.
 */
export function manifestPlugin(browser: 'chrome' | 'firefox'): Plugin {
  const outDir = resolve(rootDir, 'dist', browser);

  return {
    name: `${browser}-manifest-plugin`,
    closeBundle() {
      const baseManifest = JSON.parse(
        readFileSync(resolve(rootDir, 'manifests/manifest.base.json'), 'utf-8')
      );
      const browserManifest = JSON.parse(
        readFileSync(resolve(rootDir, `manifests/manifest.${browser}.json`), 'utf-8')
      );

      const merged = deepMerge(baseManifest, browserManifest);

      mkdirSync(outDir, { recursive: true });
      writeFileSync(resolve(outDir, 'manifest.json'), JSON.stringify(merged, null, 2));

      // Copy static assets if they exist
      try {
        cpSync(resolve(rootDir, 'src/assets'), resolve(outDir, 'assets'), { recursive: true });
      } catch {
        // Assets folder may not exist yet
      }

      // Copy popup HTML and CSS
      try {
        const popupDir = resolve(outDir, 'popup');
        mkdirSync(popupDir, { recursive: true });
        cpSync(
          resolve(srcDir, 'extension/popup/popup.html'),
          resolve(popupDir, 'popup.html')
        );
        cpSync(
          resolve(srcDir, 'extension/popup/popup.css'),
          resolve(popupDir, 'popup.css')
        );
      } catch (error) {
        console.warn('Failed to copy popup files:', error);
      }

      // The several-chats page, opened in its own tab
      try {
        const bulkDir = resolve(outDir, 'bulk');
        mkdirSync(bulkDir, { recursive: true });
        for (const file of ['bulk.html', 'bulk.css']) {
          cpSync(resolve(srcDir, 'extension/bulk', file), resolve(bulkDir, file));
        }
      } catch (error) {
        console.warn('Failed to copy the several-chats page:', error);
      }

      // The print page, opened in its own tab
      mkdirSync(resolve(outDir, 'print'), { recursive: true });
      cpSync(resolve(srcDir, 'extension/print/print.html'), resolve(outDir, 'print/print.html'));

      // PDF fallback faces (CJK, Cyrillic, Latin Extended...), fetched by the
      // PDF exporter only when a conversation needs them.
      try {
        cpSync(resolve(rootDir, 'build/.generated/pdf-fonts'), resolve(outDir, 'fonts/pdf'), {
          recursive: true,
        });
      } catch (error) {
        console.warn('Failed to copy PDF fallback fonts:', error);
      }

      // Copy locales folder
      try {
        cpSync(resolve(rootDir, '_locales'), resolve(outDir, '_locales'), { recursive: true });
      } catch (error) {
        console.warn('Failed to copy locales:', error);
      }
    },
  };
}
