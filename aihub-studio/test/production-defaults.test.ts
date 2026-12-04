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
import type { LoadedConfig } from '../src/config.js';
import { AihubmaxClient } from '../src/apiClient.js';
import { selectionPlan } from '../src/selection.js';
import { describe, models, validateGeneration } from '../src/models.js';
import { fixtureTransport } from './fixture-transport.js';

const exec = promisify(execFile);
const cfg = (skill: string, configured?: string[]): LoadedConfig => ({
  skill,
  baseUrl: 'https://example.invalid',
  apiKey: 'fixture',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { policy: 'auto', models: configured, sources: {} },
});
const generation = { operation: 'image-generate', original_request: 'A blue circle', prompt: 'A blue circle' };
const editing = {
  ...generation,
  operation: 'image-edit',
  inputs: { images: ['https://example.invalid/source.png'], mask: 'https://example.invalid/mask.png' },
};

test('8.0.0 image defaults unlock GPT Image 2.6 for both generation and editing while respecting personal config', async () => {
  for (const image_priority of ['speed', 'detail']) {
    const suffix = image_priority === 'detail' ? 'sunburst' : 'flare';
    const created = (await selectionPlan(cfg('aihub-image'), { ...generation, image_priority })).candidates[0]!;
    assert.equal(created.model, `gpt-image-2.6-${suffix}`);
    assert.deepEqual(created.params, { prompt: generation.prompt });
    const edited = (await selectionPlan(cfg('aihub-image'), { ...editing, image_priority })).candidates[0]!;
    assert.equal(edited.model, `gpt-image-2.6-${suffix}`);
    assert.deepEqual(edited.params, { prompt: generation.prompt, image_urls: editing.inputs.images, mask_url: editing.inputs.mask });
  }
  const personal = cfg('aihub-image', ['gpt-image-2.6-sunburst', 'gpt-image-2.5-flare']);
  assert.equal((await selectionPlan(personal, generation)).candidates[0]?.model, 'gpt-image-2.6-sunburst');
  assert.equal((await selectionPlan(personal, editing)).candidates[0]?.model, 'gpt-image-2.6-sunburst');
  const fixed = await selectionPlan(personal, { ...editing, model: 'gpt-image-2.6-flare' });
  assert.equal(fixed.policy, 'off');
  assert.equal(fixed.candidates[0]?.model, 'gpt-image-2.6-flare');
  assert.equal(fixed.candidates[0]?.rejection, undefined);
});

test('GPT Image 2.6 describes V3 protocol and accepts editing, SVG and GIF', async () => {
  for (const model of ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
    const contract = await describe(model);
    assert.equal(contract.protocol, 'v3-async-task');
    assert.equal(contract.endpoint, 'POST /v3/task/submit');
    for (const quality of ['auto', 'low', 'medium', 'high']) {
      assert.equal((await validateGeneration('image', model, { prompt: 'A circle', quality })).endpointPath, '/v3/task/submit');
    }
    assert.equal((await validateGeneration('image', model, { prompt: 'Edit', image_urls: ['https://example.invalid/a.png'], mask_url: 'https://example.invalid/m.png' })).endpointPath, '/v3/task/submit');
    for (const output_format of ['gif', 'svg']) {
      assert.equal((await validateGeneration('image', model, { prompt: 'A badge', output_format })).endpointPath, '/v3/task/submit');
    }
  }
});

test('model discovery marks 8.0.0 V3 defaults across image, video, audio and music', async () => {
  const ids = [
    'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare',
    'seedance-2.5', 'seedance-2.5-c', 'sync-3', 'fabric-1.0[720p]',
    'eleven_v4/text-to-speech', 'eleven_v4/text-to-dialogue', 'paraformer-v2', 'suno/music',
  ];
  const client = new AihubmaxClient(cfg('aihub-image'));
  client.listLiveModels = async () => new Map(ids.map(id => [id, { id }]));
  client.getPricing = async () => ({
    models: new Map(ids.map(id => [id, { model_name: id, enable_groups: ['auto'] }])),
    groupRatio: { auto: 1 },
  });
  const output = await models(client);
  const defaults = output.models.filter(row => row.default).map(row => row.model);
  for (const expected of ['gpt-image-2.6-flare', 'seedance-2.5', 'sync-3', 'fabric-1.0', 'eleven_v4/text-to-speech', 'eleven_v4/text-to-dialogue', 'paraformer-v2', 'suno/music']) {
    assert.ok(defaults.includes(expected), `missing default: ${expected}`);
  }
});

test('packaged V3 CLI submits 8.0.0 defaults with sync SUCCESS handling and resumes without replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-production-defaults-'));
  const audioPath = join(dir, 'fixture.wav');
  const imagePath = join(dir, 'fixture.png');
  await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.1', '-y', audioPath]);
  await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=16x16', '-frames:v', '1', '-y', imagePath]);
  const audio = await readFile(audioPath);
  const image = await readFile(imagePath);
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  let base = '';
  const liveIds = ['gpt-image-2.6-flare', 'eleven_v4/text-to-speech', 'suno/music'];
  const server = createServer(async (req, res) => {
    const json = (value: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.url === '/v1/models') return json({ data: liveIds.map(id => ({ id })) });
    if (req.url === '/api/pricing') {
      return json({ data: liveIds.map(model_name => ({ model_name, enable_groups: ['auto'] })), group_ratio: { auto: 1 } });
    }
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { model: string; input: Record<string, unknown> };
      posts.push(body);
      const isImage = body.model.startsWith('gpt-image');
      return json({
        task_id: `fixture-${posts.length}`,
        model: body.model,
        status: 'SUCCESS',
        data: isImage
          ? { image_url: `${base}/fixture.png` }
          : body.model === 'suno/music'
            ? { musics: [{ music_id: 'track-1', title: 'Piano', audio_url: `${base}/fixture.wav` }] }
            : { audio_url: `${base}/fixture.wav` },
      });
    }
    const isImage = req.url === '/fixture.png';
    res.setHeader('Content-Type', isImage ? 'image/png' : 'audio/wav');
    res.end(isImage ? image : audio);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = {
    ...process.env,
    ...fixtureTransport(base),
    AIHUB_API_KEY: 'offline-production-defaults',
    AIHUB_IMAGE_MODELS: '',
    AIHUB_AUDIO_MODELS: '',
    AIHUB_MUSIC_MODELS: '',
    AIHUB_MODEL_FALLBACK_POLICY: '',
  };
  const cli = async (skill: string, ...args: string[]) => {
    const { stdout } = await exec(process.execPath, [resolve('scripts/aihub.mjs'), ...args, '--skill', skill, '--no-global-config'], { cwd: dir, env, timeout: 90_000 });
    return JSON.parse(stdout);
  };
  try {
    const cases = [
      ['aihub-image', generation, 'gpt-image-2.6-flare'],
      ['aihub-image', editing, 'gpt-image-2.6-flare'],
      ['aihub-audio', { operation: 'audio-tts', original_request: 'Say hello', prompt: 'Hello', requirements: { voice_id: 'existing-eleven-voice' } }, 'eleven_v4/text-to-speech'],
      ['aihub-music', { operation: 'music-description', original_request: 'Piano music', prompt: 'Piano music' }, 'suno/music'],
    ] as const;
    for (const [skill, request, expectedModel] of cases) {
      const requestPath = join(dir, 'request.json');
      await writeFile(requestPath, JSON.stringify(request));
      const done = await cli(skill, 'run', '--request-file', requestPath, '--output-dir', dir);
      assert.equal(done.status, 'delivered', JSON.stringify(done));
      assert.equal(done.files.length, 1);
      assert.equal(posts.at(-1)?.model, expectedModel);
      if (expectedModel === 'suno/music') {
        assert.deepEqual(done.result.entities, { music_id: ['track-1'] });
      }
      const count = posts.length;
      const resumed = await cli(skill, 'continue', '--record', done.run_record);
      assert.equal(resumed.status, 'delivered');
      assert.equal(posts.length, count);
      assert.equal(resumed.model, expectedModel);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
