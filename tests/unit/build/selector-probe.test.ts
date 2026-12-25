import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { runInNewContext } from 'vm';
import { expect, it } from 'vitest';
import { PLATFORM_HOSTS } from '../../../src/shared/sites';

it('generates a probe that knows every supported site', () => {
  const script = resolve(__dirname, '../../../scripts/selector-probe.mjs');
  const probe = execFileSync(process.execPath, [script, '--stdout'], { encoding: 'utf-8' });

  for (const [platform, hosts] of Object.entries(PLATFORM_HOSTS)) {
    for (const hostname of hosts) {
      const report = runInNewContext(probe, {
        location: { hostname, origin: `https://${hostname}`, pathname: '/c/1' },
        document: { querySelectorAll: () => [], documentElement: { lang: 'en' } },
        console: { log: () => undefined },
      }) as { platform: string; dead: string[] };
      expect(report.platform).toBe(platform);
      expect(report.dead.length).toBeGreaterThan(3);
    }
  }
}, 30_000);
