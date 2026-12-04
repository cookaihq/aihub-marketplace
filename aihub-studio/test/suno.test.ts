import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { selectionPlan } from '../src/selection.js';
import { validateGeneration, describe } from '../src/models.js';
import { sunoParameters } from '../src/suno.js';
import type { LoadedConfig } from '../src/config.js';
import { fixtureTransport } from './fixture-transport.js';

const cfg = (models?: string[]): LoadedConfig => ({
  skill: 'aihub-music',
  apiKey: 'fixture',
  baseUrl: 'https://example.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { models, policy: 'auto', sources: {} },
});
const request = { operation: 'music-description', original_request: '写一首歌曲', prompt: '温暖的中文民谣' };

test('three Suno V3 scenes default to suno/music with chirp-v6 and preserve exact lyrics', async () => {
  const cases = [
    ['music-description', { mv: 'chirp-v6', prompt: request.prompt, instrumental: false }],
    ['music-lyrics', { mv: 'chirp-v6', prompt: request.prompt, instrumental: false }],
    ['music-instrumental', { mv: 'chirp-v6', tags: request.prompt, prompt: request.prompt, instrumental: true }],
  ] as const;
  for (const [operation, expected] of cases) {
    const plan = await selectionPlan(cfg(), { ...request, operation });
    assert.equal(plan.source, 'built-in');
    assert.equal(plan.candidates[0]?.model, 'suno/music');
    assert.equal(plan.candidates[0]?.protocol, 'v3-async-task');
    assert.deepEqual(plan.candidates[0]?.params, expected);
    assert.equal(plan.candidates[0]?.rejection, undefined);
  }
  const lyrics = '[Verse]\n逐字保留 👋';
  const plan = await selectionPlan(cfg(), {
    ...request,
    operation: 'music-lyrics',
    prompt: lyrics,
    requirements: { max_mode: true, vocal_gender: 'Female', style: 'warm folk', title: '河流' },
  });
  assert.equal(plan.candidates[0]?.params?.vocal_gender, 'f');
  assert.equal(plan.candidates[0]?.params?.max_mode, true);
  assert.equal(plan.candidates[0]?.params?.tags, 'warm folk');
  assert.equal(plan.candidates[0]?.params?.title, '河流');
  assert.ok(plan.candidates[0]?.cost_estimate?.is_estimate);
  assert.equal((await describe('suno/music')).protocol, 'v3-async-task');
});

test('retired suno-v6* models explain migration to suno/music without silent rewrite', async () => {
  for (const legacy of ['suno-v6', 'suno-v6-mini', 'suno-v6-wild']) {
    await assert.rejects(() => validateGeneration('audio', legacy, { prompt: 'song' }), /suno\/music/);
    await assert.rejects(() => describe(legacy), /suno\/music/);
    const planned = await selectionPlan(cfg(), { ...request, model: legacy });
    assert.deepEqual(planned.candidates, []);
    assert.match(planned.excluded[0]?.reason ?? '', /suno\/music/);
  }
  assert.equal((await validateGeneration('audio', 'suno/music', { prompt: 'song', mv: 'chirp-v6' })).endpointPath, '/v3/task/submit');
  assert.deepEqual(sunoParameters('suno/music', { prompt: 'song', vocal_gender: 'Male' }), { prompt: 'song', vocal_gender: 'm', mv: 'chirp-v6' });
});

test('packaged Suno V3 delivery keeps two tracks, persists music_id entities and resumes without replay', async () => {
  const exec = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), 'aihub-suno-'));
  const wav = join(dir, 'fixture.wav');
  await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.1', '-y', wav]);
  const bytes = await readFile(wav);
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  const gets: string[] = [];
  let base = '';
  let count = 2;
  const task = () => ({
    task_id: 'suno-task',
    status: 'SUCCESS',
    model: 'suno/music',
    data: {
      musics: Array.from({ length: count }, (_, i) => ({
        music_id: 'track-' + i,
        title: 'Song ' + i,
        lyrics: 'Verse ' + i,
        audio_url: base + '/track-' + i + '.wav',
      })),
    },
  });
  const server = createServer(async (req, res) => {
    const json = (value: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.url === '/v1/models') return json({ data: [{ id: 'suno/music' }] });
    if (req.url === '/api/pricing') return json({ data: [{ model_name: 'suno/music', enable_groups: ['auto'] }], group_ratio: { auto: 1 } });
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      posts.push(JSON.parse(raw));
      return json(task());
    }
    if (req.url === '/v3/task/suno-task') return json(task());
    if (req.url?.startsWith('/track-')) {
      gets.push(req.url);
      res.setHeader('Content-Type', 'audio/wav');
      return res.end(bytes);
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (...args: string[]) => JSON.parse((await exec(process.execPath, [resolve('scripts/aihub.mjs'), ...args, '--skill', 'aihub-music', '--no-global-config'], {
    cwd: dir,
    timeout: 90_000,
    env: { ...process.env, ...fixtureTransport(base), AIHUB_API_KEY: 'fixture', AIHUB_MUSIC_MODELS: '' },
  })).stdout);
  try {
    const path = join(dir, 'request.json');
    await writeFile(path, JSON.stringify({
      ...request,
      operation: 'music-lyrics',
      prompt: '[Verse]\nHello',
      requirements: { vocal_gender: 'Female', style: 'folk' },
    }));
    const done = await call('run', '--request-file', path, '--output-dir', dir);
    assert.equal(done.status, 'delivered');
    assert.equal(done.files.length, 2);
    assert.deepEqual(done.result.entities, { music_id: ['track-0', 'track-1'] });
    assert.deepEqual(gets, ['/track-0.wav', '/track-1.wav']);
    assert.equal(posts[0]?.model, 'suno/music');
    assert.equal(posts[0]?.input.vocal_gender, 'f');
    assert.equal((await call('continue', '--record', done.run_record)).status, 'delivered');
    assert.equal(posts.length, 1);
    assert.equal(gets.length, 2);

    count = 1;
    const single = await call('run', '--request-file', path, '--output-dir', dir);
    assert.equal(single.files.length, 1);
    assert.deepEqual(single.result.entities, { music_id: ['track-0'] });
    assert.equal(posts.length, 2);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
