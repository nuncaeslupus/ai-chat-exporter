import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '../../../docs/store-listings/chrome-description');

describe('store descriptions', () => {
  it.each(readdirSync(DIR).filter((f) => f.endsWith('.txt')))(
    '%s fits the Edge Add-ons rules',
    (file) => {
      const text = readFileSync(join(DIR, file), 'utf-8').trim();
      expect(text.length).toBeGreaterThanOrEqual(250);
      expect(text.length).toBeLessThanOrEqual(10_000);
      expect(text).not.toMatch(/chrome|firefox/i);
      // Edge reads a full-width bracket after a link as part of it.
      expect(text).not.toMatch(/https:\/\/[^\s）]*）/);
    }
  );
});
