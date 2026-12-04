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
import type { LoadedConfig } from '../src/config.js';
import { selectionPlan } from '../src/selection.js';
import { describe, validateGeneration } from '../src/models.js';
import { fixtureTransport } from './fixture-transport.js';

const music = 'music_v2_5/music';
const config = (skill: string, models?: string[]): LoadedConfig => ({
  skill, apiKey: 'fixture', baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  speech: { defaultVoiceId: 'MiniMax-specific-voice', source: 'fixture' },
  modelSelection: { policy: 'auto', models, sources: {} },
});
const speechRequest = { operation: 'audio-tts', original_request: 'Read this text aloud', prompt: '[whispering] Hello café 👋' };
const musicRequest = { operation: 'music-description', original_request: 'Make an instrumental', prompt: 'Gentle piano' };
const chunk = { text: '', duration_ms: 3000, positive_styles: ['ambient'] };
const planParams = (extra: Record<string, unknown> = {}) => ({ composition_plan: { chunks: [{ ...chunk, ...extra }] } });
const validate = (params: Record<string, unknown>) => validateGeneration('audio', music, params);

test('ElevenLabs V3 defaults preserve explicit selection and personal order', async () => {
  assert.equal((await selectionPlan(config('aihub-audio'), speechRequest)).candidates[0]?.model, 'eleven_v4/text-to-speech');
  assert.equal((await selectionPlan(config('aihub-music'), musicRequest)).candidates[0]?.model, 'suno/music');
  const configured = await selectionPlan(config('aihub-audio', ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech', 'paraformer-v2']), speechRequest);
  assert.deepEqual(configured.candidates.map(c => c.model), ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech']);
  assert.equal(configured.source, 'configuration');
  assert.equal(configured.excluded.length, 1);
  assert.match(configured.candidates[0]?.rejection ?? '', /voice_id/);
  const requirements = { voice_id: 'explicit-existing-id' };
  const explicit = await selectionPlan(config('aihub-audio', ['eleven_v4_turbo/text-to-speech']), { ...speechRequest, model: 'eleven_v4/text-to-speech', requirements });
  assert.equal(explicit.source, 'user');
  assert.equal(explicit.policy, 'off');
  assert.deepEqual(explicit.candidates[0]?.params, { text: speechRequest.prompt, ...requirements });
  const native = await selectionPlan(config('aihub-music', [music, 'lyria-3-pro-preview']), { ...musicRequest, model: 'lyria-3-pro-preview' });
  assert.deepEqual(native.candidates.map(c => c.model), ['lyria-3-pro-preview']);
});

test('TTS V3 options remain exact and MiniMax parameters cannot leak into ElevenLabs', async () => {
  const requirements = {
    voice_id: 'custom voice ID', voice_settings: { stability: 0, similarity_boost: 1 }, seed: 4294967295, language_code: 'zh',
    apply_text_normalization: 'off', timestamps: true, enable_safety_checker: false, output_format: 'opus_48000_192',
  };
  for (const model of ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech']) {
    const p = await selectionPlan(config('aihub-audio'), { ...speechRequest, model, requirements });
    assert.equal(p.candidates[0]?.rejection, undefined);
    assert.deepEqual(p.candidates[0]?.params, { text: speechRequest.prompt, ...requirements });
    assert.equal((await describe(model)).protocol, 'v3-async-task');
    await assert.rejects(() => validateGeneration('audio', model, { prompt: 'old field' }), /text/);
  }
});

test('music_v2_5/music validates prompt, composition_plan, and rejects legacy seconds duration', async () => {
  const requirements = { music_length_ms: 60001, force_instrumental: true, output_format: 'pcm_44100' };
  const prompt = await selectionPlan(config('aihub-music', [music]), { ...musicRequest, requirements });
  assert.deepEqual(prompt.candidates[0]?.params, { prompt: musicRequest.prompt, ...requirements });
  assert.equal(prompt.candidates[0]?.rejection, undefined);
  const composition = { chunks: [{ ...chunk, duration_ms: 59900, text: '[Verse 1]\nHello' }] };
  const plan = await selectionPlan(config('aihub-music'), {
    operation: 'music-description', original_request: 'Follow this plan', model: music,
    requirements: { composition_plan: composition, seed: 42 },
  });
  assert.equal(plan.candidates[0]?.rejection, undefined);
  assert.deepEqual(plan.candidates[0]?.params, { composition_plan: composition, seed: 42 });
  await assert.rejects(() => validate({}), /prompt or composition_plan/);
  await assert.rejects(() => validate({ prompt: 'Piano', duration: 60 }), /music_length_ms/);
  await assert.rejects(() => validate({ prompt: 'Piano', music_length_ms: 2999 }), /music_length_ms/);
  assert.equal((await describe(music)).protocol, 'v3-async-task');
  await validate(planParams());
});

test('packaged V3 CLI preserves audio containers through polling and download recovery', async () => {
  const exec = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), 'aihub-elevenlabs-'));
  const files = new Map<string, Buffer>();
  for (const [extension, codec] of [['wav', 'pcm_s16le'], ['ogg', 'libopus'], ['mp3', 'libmp3lame']]) {
    const path = join(dir, `fixture.${extension}`);
    await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-c:a', codec!, '-y', path]);
    files.set(extension!, await readFile(path));
  }
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  const queries: string[] = [];
  const models = ['eleven_v4/text-to-speech', 'eleven_v4/text-to-dialogue', music];
  let base = '';
  let settled = false;
  let serveMusic = false;
  const server = createServer(async (req, res) => {
    const json = (data: unknown, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.url === '/v1/models') return json({ data: models.map(id => ({ id })) });
    if (req.url === '/api/pricing') {
      return json({ data: models.map(model_name => ({ model_name, enable_groups: ['auto'] })), group_ratio: { auto: 1 } });
    }
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      let text = '';
      for await (const piece of req) text += piece;
      const body = JSON.parse(text) as { model: string; input: Record<string, unknown> };
      posts.push(body);
      return json({ task_id: `eleven-${posts.length}`, model: body.model, status: 'IN_PROGRESS' });
    }
    if (req.url?.startsWith('/v3/task/')) {
      queries.push(req.url);
      const index = Number(req.url.split('-').at(-1)) - 1;
      const model = posts[index]?.model;
      return json({
        task_id: `eleven-${index + 1}`,
        model,
        status: settled ? 'SUCCESS' : 'IN_PROGRESS',
        ...(settled ? { data: { audio_url: `${base}/asset-${index}.pcm` } } : {}),
      });
    }
    const asset = /^\/asset-(\d)\.pcm$/.exec(req.url ?? '');
    if (asset) {
      if (asset[1] === '2' && !serveMusic) return json({ error: 'Not ready' }, 404);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(files.get(['mp3', 'ogg', 'wav'][Number(asset[1])]!));
    }
    return json({ error: 'Unexpected route' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const requestPath = join(dir, 'request.json');
  const call = async (skill: string, ...args: string[]) => {
    try {
      const { stdout } = await exec(process.execPath, [resolve('scripts/aihub.mjs'), ...args, '--skill', skill, '--no-global-config'], {
        cwd: dir,
        env: {
          ...process.env,
          ...fixtureTransport(base),
          AIHUB_API_KEY: 'offline-elevenlabs',
          AIHUB_AUDIO_MODELS: 'eleven_v4/text-to-speech',
          AIHUB_MUSIC_MODELS: 'suno/music',
        },
        timeout: 90_000,
      });
      return JSON.parse(stdout);
    } catch (error) {
      const { stdout } = error as { stdout?: string };
      if (!stdout) throw error;
      return JSON.parse(stdout);
    }
  };
  try {
    for (const [index, model] of models.entries()) {
      settled = false;
      const isMusic = model === music;
      const skill = isMusic ? 'aihub-music' : 'aihub-audio';
      const request = {
        ...(isMusic ? musicRequest : index === 1 ? { operation: 'audio-dialogue', original_request: 'Read the dialogue in order' } : speechRequest),
        model,
        requirements: isMusic
          ? { music_length_ms: 60000, output_format: 'pcm_44100' }
          : (index === 1
            ? { inputs: [{ text: 'Hi', voice_id: 'existing-voice' }, { text: 'Hello', voice_id: 'other-voice' }], output_format: 'opus_48000_128', seed: 0 }
            : { voice_id: 'existing-voice', voice_settings: { stability: 0 } }),
      };
      await writeFile(requestPath, JSON.stringify(request));
      const planned = await call(skill, 'plan', '--request-file', requestPath);
      assert.equal(planned.candidates[0].rejection, undefined);
      const start = await call(skill, 'run', '--request-file', requestPath, '--output-dir', dir, '--wait-seconds', '0');
      assert.ok(['submitted', 'waiting'].includes(start.status), JSON.stringify(start));
      assert.equal(posts.length, index + 1);
      assert.equal(posts[index]?.model, model);
      const waiting = await call(skill, 'continue', '--record', start.run_record, '--wait-seconds', '0');
      assert.equal(waiting.status, 'waiting');
      assert.equal(waiting.task_id, start.task_id);
      settled = true;
      let delivered = await call(skill, 'continue', '--record', start.run_record, '--wait-seconds', '0');
      if (isMusic) {
        assert.equal(delivered.status, 'download_failed');
        serveMusic = true;
        delivered = await call(skill, 'continue', '--record', start.run_record, '--wait-seconds', '0');
      }
      assert.equal(delivered.status, 'delivered', JSON.stringify(delivered));
      assert.equal(delivered.files.length, 1);
      assert.ok(delivered.files[0].path.endsWith(['.mp3', '.ogg', '.wav'][index]));
      assert.equal(delivered.files[0].mime_type, ['audio/mpeg', 'audio/ogg', 'audio/wav'][index]);
      const resumed = await call(skill, 'resume', '--record', delivered.result.record, '--wait-seconds', '0');
      assert.equal(resumed.status, 'delivered');
      assert.equal(posts.length, index + 1);
    }
    assert.ok(queries.length >= 6);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
