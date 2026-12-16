import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve(__dirname, '../../../build/store-status.cjs');
// Preloaded into the script: answers the store APIs from FETCH_STUB_MODE.
const STUB = join(mkdtempSync(join(tmpdir(), 'store-status-')), 'fetch-stub.cjs');
writeFileSync(
  STUB,
  `const mode = process.env.FETCH_STUB_MODE;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('oauth2')) return json(200, { access_token: 'stub-token' });
  if (u.includes(':fetchStatus')) {
    return mode === 'chrome-fails'
      ? json(500, { error: 'boom' })
      : json(200, {
          lastAsyncUploadState: 'SUCCEEDED',
          publishedItemRevisionStatus: { state: 'PUBLISHED' },
        });
  }
  if (u.includes('addons.mozilla.org')) {
    return json(200, {
      results: [{ version: '1.5.0', channel: 'listed', file: { status: 'public', created: 'x' } }],
    });
  }
  throw new Error(\`unexpected \${u}\`);
};
`
);
const PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
const SECRETS = {
  CWS_SERVICE_ACCOUNT_JSON: JSON.stringify({
    client_email: 'fake@example.test',
    private_key: PRIVATE_KEY,
  }),
  WEB_EXT_API_KEY: 'user:fake-issuer',
  WEB_EXT_API_SECRET: 'fake-amo-secret',
};

function run(env: Record<string, string>, mode = '') {
  const { PATH, HOME } = process.env;
  const result = spawnSync('node', ['--require', STUB, SCRIPT], {
    env: { PATH, HOME, FETCH_STUB_MODE: mode, ...env },
    encoding: 'utf-8',
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

describe('store-status', () => {
  it('skips both stores when no keys are set', () => {
    const { code, out } = run({});
    expect(code).toBe(0);
    expect(out).toContain('Chrome Web Store: CWS_SERVICE_ACCOUNT_JSON missing, skipped');
    expect(out).toContain('Firefox Add-ons: AMO keys missing, skipped');
  });

  it('prints both statuses without leaking credentials', () => {
    const { code, out } = run(SECRETS);
    expect(code).toBe(0);
    expect(out).toContain('PUBLISHED');
    expect(out).toContain('1.5.0  channel=listed  file=public');
    // eyJ: any JWT (the AMO one is signed from the fake issuer and secret).
    for (const secret of ['fake-issuer', 'fake-amo-secret', 'PRIVATE KEY', 'stub-token', 'eyJ']) {
      expect(out).not.toContain(secret);
    }
  });

  it('still reports Firefox and exits 1 when Chrome fails', () => {
    const { code, out } = run(SECRETS, 'chrome-fails');
    expect(code).toBe(1);
    expect(out).toContain('chrome:');
    expect(out).toContain('1.5.0  channel=listed');
  });
});
