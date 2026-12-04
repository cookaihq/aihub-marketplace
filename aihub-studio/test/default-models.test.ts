import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { fixtureTransport } from './fixture-transport.js';

const exec = promisify(execFile);

test('packaged defaults submit the documented video bodies, deliver media, and preserve saved plans', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-default-video-'));
  const videoPath = join(dir, 'fixture.mp4');
  await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:d=0.2', '-y', videoPath]);
  const video = await readFile(videoPath);
  const posts: Array<Record<string, unknown>> = [];
  let base = '';
  let visible = ['sync-3', 'fabric-1.0[720p]'];
  const server = createServer(async (req, res) => {
    const json = (value: unknown, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (req.url === '/v1/models') return json({ data: visible.map(id => ({ id })) });
    if (req.url === '/api/pricing') return json({ data: ['sync-3', 'fabric-1.0'].map(model_name => ({ model_name, quota_type: 1, model_price: 0.2 })) });
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      let text = ''; for await (const chunk of req) text += chunk;
      const body = JSON.parse(text); posts.push(body);
      return json({ task_id: `fixture-${posts.length}`, status: 'SUCCESS', model: body.model, data: { video: { url: `${base}/fixture.mp4` } } });
    }
    if (req.url === '/fixture.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end(video); }
    return json({ error: 'Unexpected route' }, 404);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { ...process.env, ...fixtureTransport(base), AIHUB_API_KEY: 'offline-default-models',
    AIHUB_VIDEO_MODELS: '', AIHUB_MODEL_FALLBACK_POLICY: '', AIHUB_MODEL_MAX_ATTEMPTS: '' };
  const call = async (extra: NodeJS.ProcessEnv, ...args: string[]) => {
    try {
      const { stdout } = await exec(process.execPath, [resolve('scripts/aihub.mjs'), ...args, '--skill', 'aihub-video', '--no-global-config'],
        { cwd: dir, env: { ...env, ...extra }, timeout: 60_000 });
      return JSON.parse(stdout);
    } catch (error) {
      const { stdout } = error as { stdout?: string };
      if (!stdout) throw error;
      return JSON.parse(stdout);
    }
  };
  const request = join(dir, 'request.json');
  try {
    for (const [operation, visual] of [['video-lipsync', 'videos'], ['video-avatar', 'images']]) {
      const url = `https://fixtures.invalid/${visual}`;
      await writeFile(request, JSON.stringify({ operation, original_request: 'Use this recording with the supplied visual',
        inputs: { [visual!]: [url], audios: ['https://fixtures.invalid/voice.wav'] } }));
      const output = await call({}, 'run', '--request-file', request, '--output-dir', dir);
      assert.equal(output.status, 'delivered', JSON.stringify(output)); assert.equal(output.files.length, 1);
      const expected = operation === 'video-lipsync'
        ? { model: 'sync-3', input: { video_url: url, audio_url: 'https://fixtures.invalid/voice.wav' } }
        : { model: 'fabric-1.0', input: { image_url: url, audio_url: 'https://fixtures.invalid/voice.wav', resolution: '720p' } };
      assert.deepEqual(posts.at(-1), expected);
      const count = posts.length;
      const resumed = await call({ AIHUB_VIDEO_MODELS: 'omnihuman-1.5' }, 'continue', '--record', output.run_record);
      assert.equal(resumed.status, 'delivered'); assert.equal(posts.length, count);
      assert.equal(resumed.model, expected.model);
    }
    // A visible 480p billing variant cannot authorize the default 720p request.
    visible = ['fabric-1.0[480p]'];
    const stopped = await call({}, 'run', '--request-file', request, '--output-dir', dir);
    assert.equal(stopped.status, 'no_compatible_model'); assert.equal(posts.length, 2);
  } finally {
    server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('retired aihub-understanding requests fail closed before any network call in Studio 8.0.0', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-retired-understanding-'));
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.writeHead(500);
    res.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = join(dir, 'request.json');
  await writeFile(request, JSON.stringify({
    operation: 'understanding',
    original_request: 'Analyze this image',
    prompt: 'Analyze',
    inputs: { images: ['https://fixtures.invalid/image.png'] },
  }));
  const env = { ...process.env, ...fixtureTransport(base), AIHUB_API_KEY: 'offline-default-models' };
  try {
    let failed = false;
    try {
      await exec(process.execPath, [resolve('scripts/aihub.mjs'), 'run', '--request-file', request, '--output-dir', dir,
        '--skill', 'aihub-image', '--no-global-config'], { cwd: dir, env, timeout: 30_000 });
    } catch (error) {
      failed = true;
      const { stdout } = error as { stdout?: string };
      assert.match(stdout ?? '', /retired|8\.0\.0|understanding/i);
    }
    assert.equal(failed, true);
    assert.equal(requests, 0);
  } finally {
    server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
