import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve(__dirname, '../../../build/amo-previews.cjs');
const DIR = mkdtempSync(join(tmpdir(), 'amo-previews-'));
// Preloaded into the script: answers AMO and logs each call to CALL_LOG.
const STUB = join(DIR, 'fetch-stub.cjs');
writeFileSync(
  STUB,
  `const { appendFileSync } = require('fs');
let next = 100;
globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  const path = String(url).replace(/^.*ai-chat-exporter-and-printer/, '');
  appendFileSync(process.env.CALL_LOG, method + ' ' + path + ' ' + (typeof init.body === 'string' ? init.body : '') + '\\n');
  const json = (status, body) => new Response(JSON.stringify(body), { status });
  if (method === 'GET') return json(200, { previews: [{ id: 1 }, { id: 2 }] });
  if (method === 'POST') {
    return process.env.FAIL_UPLOAD ? json(400, { detail: 'bad image' }) : json(201, { id: next++ });
  }
  return method === 'DELETE' ? new Response(null, { status: 204 }) : json(200, {});
};
`
);

function run(env: Record<string, string> = {}) {
  const log = join(DIR, `calls-${Math.random()}.log`);
  writeFileSync(log, '');
  const { PATH, HOME } = process.env;
  const result = spawnSync('node', ['--require', STUB, SCRIPT], {
    env: {
      PATH,
      HOME,
      CALL_LOG: log,
      WEB_EXT_API_KEY: 'user:fake',
      WEB_EXT_API_SECRET: 'fake-secret',
      ...env,
    },
    encoding: 'utf-8',
  });
  const calls = readFileSync(log, 'utf-8')
    .trim()
    .split('\n')
    .map((c) => c.trimEnd())
    .filter(Boolean);
  return { code: result.status, out: result.stdout + result.stderr, calls };
}

describe('amo-previews', () => {
  it('uploads the five screenshots with captions, then deletes the old ones', () => {
    const { code, calls } = run();
    expect(code).toBe(0);
    const methods = calls.map((c) => c.split(' ')[0]);
    expect(methods).toEqual([
      'GET',
      ...Array.from({ length: 5 }, () => ['POST', 'PATCH']).flat(),
      'DELETE',
      'DELETE',
    ]);
    const patch = JSON.parse((calls[2] ?? '').split(' ').slice(2).join(' ')) as {
      caption: Record<string, string>;
    };
    const { caption } = patch;
    expect(caption['en-US']).toBe('Save or print your AI chats');
    // AMO refuses the whole caption if it holds a language it has no listings in (ca, hi, id).
    expect(Object.keys(caption).sort()).toEqual(
      'de en-US es-ES fr it ja ko nl pl pt-BR pt-PT tr uk vi zh-CN zh-TW'.split(' ')
    );
    expect(calls.slice(-2)).toEqual(['DELETE /previews/1/', 'DELETE /previews/2/']);
  });

  it('keeps the old screenshots when an upload fails', () => {
    const { code, calls, out } = run({ FAIL_UPLOAD: '1' });
    expect(code).toBe(1);
    expect(out).toContain('bad image');
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('stops before any call without keys', () => {
    const { code, calls } = run({ WEB_EXT_API_KEY: '', WEB_EXT_API_SECRET: '' });
    expect(code).toBe(1);
    expect(calls).toEqual([]);
  });
});
