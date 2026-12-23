import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve(__dirname, '../../../build/edge-publish.cjs');
const dir = mkdtempSync(join(tmpdir(), 'edge-publish-'));
const zip = join(dir, 'a.zip');
writeFileSync(zip, 'zip');
// Preloaded into the script: logs each call and answers as the Edge API does.
const stub = join(dir, 'fetch-stub.cjs');
writeFileSync(
  stub,
  `const polls = {};
globalThis.fetch = async (url, { method, headers, body }) => {
  const path = String(url).split('/products/')[1];
  console.log(method, path, headers.Authorization === 'ApiKey k' && headers['X-ClientID'] === 'c');
  if (method === 'POST') {
    if (!path.endsWith('package')) JSON.parse(body);
    return new Response(null, { status: 202, headers: { location: 'op1' } });
  }
  polls[path] = (polls[path] ?? 0) + 1;
  const done = process.env.STUB_FAIL ? 'Failed' : 'Succeeded';
  return Response.json({ status: polls[path] === 1 ? 'InProgress' : done });
};
`
);
const SECRETS = { EDGE_PRODUCT_ID: 'p', EDGE_CLIENT_ID: 'c', EDGE_API_KEY: 'k', EDGE_POLL_MS: '1' };

const run = (env: Record<string, string>) =>
  spawnSync(process.execPath, ['--require', stub, SCRIPT, zip], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf-8',
  });

describe('edge-publish', () => {
  it('uploads the package, waits, then submits it', () => {
    const { status, stdout } = run(SECRETS);
    expect(status).toBe(0);
    expect(stdout.trim().split('\n')).toEqual([
      'POST p/submissions/draft/package true',
      'GET p/submissions/draft/package/operations/op1 true',
      'GET p/submissions/draft/package/operations/op1 true',
      'upload: Succeeded',
      'POST p/submissions true',
      'GET p/submissions/operations/op1 true',
      'GET p/submissions/operations/op1 true',
      'publish: Succeeded',
    ]);
  });

  it('does not submit when the upload fails', () => {
    const { status, stdout } = run({ ...SECRETS, STUB_FAIL: '1' });
    expect(status).toBe(1);
    expect(stdout).not.toContain('POST p/submissions true');
  });

  it('does nothing without its secrets', () => {
    const { status, stdout } = run({});
    expect(status).toBe(0);
    expect(stdout).toContain('skipped');
    expect(stdout).not.toContain('POST');
  });
});
