import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fixtureTransport } from './fixture-transport.js';

const exec = promisify(execFile);
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('delivered run returns local deterministic delivery_check without calling external models or writing review.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-delivery-check-'));
  const png = SAMPLE_PNG;
  let llmPosts = 0;
  let uploads = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-image-2.6-flare' }] }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v3/task/submit') {
      const contentType = String(req.headers['content-type'] ?? '');
      if (contentType.includes('multipart/form-data')) {
        uploads++;
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        task_id: 'task-img-1',
        model: 'gpt-image-2.6-flare',
        status: 'SUCCESS',
        data: { images: [{ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/out.png` }] },
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/out.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(png.length) });
      res.end(png);
      return;
    }
    if (url.pathname.includes('/llm/')) llmPosts++;
    if (url.pathname.includes('/files/')) uploads++;
    res.writeHead(404);
    res.end();
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Leftover AIHUB_RESULT_CHECK_* keys in legacy .env files must be ignored cleanly.
    await writeFile(join(dir, '.env'), 'AIHUB_API_KEY=synthetic-delivery-key\nAIHUB_RESULT_CHECK_ENABLED=1\nAIHUB_RESULT_CHECK_PROVIDER=aihub\nAIHUB_RESULT_CHECK_MODELS=gemini-4-hydrogen\n');
    const env = { ...process.env, ...fixtureTransport(base), AIHUB_API_KEY: '', AIHUB_IMAGE_MODELS: '' };
    const call = async (...args: string[]) => {
      try {
        const { stdout } = await exec(process.execPath, [resolve('scripts/aihub.mjs'), ...args], { cwd: dir, env, timeout: 90_000 });
        return { code: 0, output: JSON.parse(stdout) };
      } catch (error) {
        const err = error as { code?: number; stdout?: string; stderr?: string };
        return { code: err.code ?? 1, output: err.stdout ? JSON.parse(err.stdout) : { stderr: err.stderr } };
      }
    };

    const reqMatched = join(dir, 'req-matched.json');
    await writeFile(reqMatched, JSON.stringify({
      operation: 'image-generate',
      original_request: '画一张 PNG 图片',
      prompt: '1x1 pixel',
      requirements: { output_format: 'png', num_outputs: 1 },
    }));
    const matched = await call('run', '--skill', 'aihub-image', '--request-file', reqMatched, '--output-dir', join(dir, 'out-1'), '--wait-seconds', '5', '--no-global-config');
    assert.equal(matched.code, 0);
    assert.equal(matched.output.status, 'delivered');
    assert.equal(matched.output.result_check, undefined);
    assert.equal(matched.output.delivery_check.status, 'matched');
    assert.equal(matched.output.delivery_check.artifacts.length, 1);
    assert.match(matched.output.delivery_check.artifacts[0].sha256, /^[0-9a-f]{64}$/);
    assert.equal(llmPosts, 0);
    assert.equal(uploads, 0);
    await assert.rejects(readFile(join(matched.output.run_record, '..', 'review.json')));

    const reqMismatch = join(dir, 'req-mismatch.json');
    await writeFile(reqMismatch, JSON.stringify({
      operation: 'image-generate',
      original_request: '画一张 1024x1024 PNG 图片',
      prompt: '1024x1024',
      requirements: { resolution: '1024x1024', output_format: 'png' },
    }));
    const mismatched = await call('run', '--skill', 'aihub-image', '--request-file', reqMismatch, '--output-dir', join(dir, 'out-2'), '--wait-seconds', '5', '--no-global-config');
    assert.equal(mismatched.code, 0);
    assert.equal(mismatched.output.status, 'delivered');
    assert.equal(mismatched.output.delivery_check.status, 'mismatched');
    assert.ok(mismatched.output.delivery_check.checks.some((c: { id: string; verdict: string }) => c.id === 'pixel-dimensions' && c.verdict === 'mismatched'));
    assert.match(mismatched.output.feedback.user_notice, /硬性要求不符/);
    assert.equal(llmPosts, 0);
    assert.equal(uploads, 0);

    // Removed review commands and request fields are rejected cleanly.
    for (const removed of ['review', 'review-submit', 'review-recover']) {
      const res = await call(removed, '--skill', 'aihub-image', '--record', matched.output.run_record, '--no-global-config');
      assert.equal(res.code, 1);
      assert.match(res.output.error, /Unknown command/);
    }
    const reqLegacyField = join(dir, 'req-legacy.json');
    await writeFile(reqLegacyField, JSON.stringify({
      operation: 'image-generate',
      original_request: 'test',
      prompt: 'test',
      review_requirements: [{ id: 'a', text: 'b', priority: 'required' }],
    }));
    const rejected = await call('plan', '--skill', 'aihub-image', '--request-file', reqLegacyField, '--no-global-config');
    assert.equal(rejected.code, 1);
    assert.match(rejected.output.error, /review_requirements is not supported/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});
