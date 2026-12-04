import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AihubmaxClient } from '../src/apiClient.js';
import type { LoadedConfig } from '../src/config.js';
import { describe, models } from '../src/models.js';
import { selectionPlan } from '../src/selection.js';
import { generate } from '../src/workflow.js';

const cloningModels = ['voice-clone', 'minimax-voice-clone'];
const cloningIds = cloningModels.flatMap(model => [model, `minimax/${model}`, `${model}[preview]`]);
const config: LoadedConfig = {
  skill: 'aihub-audio',
  apiKey: 'offline-fixture',
  baseUrl: 'https://example.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { policy: 'auto', sources: {} },
};

test('audio planning rejects cloning as an unsupported operation', async () => {
  await assert.rejects(() => selectionPlan(config, {
    operation: 'audio-clone',
    original_request: 'Clone this voice',
    inputs: { audios: ['https://example.invalid/reference.wav'] },
  }), /Unsupported operation|Supported operations/);
});

test('old cloning preferences cannot replace speech synthesis or transcription', async () => {
  const configured: LoadedConfig = {
    ...config,
    modelSelection: {
      policy: 'auto',
      models: [...cloningIds, 'eleven_v4/text-to-speech', 'paraformer-v2'],
      sources: {},
    },
  };
  for (const [operation, expected, input] of [
    ['audio-tts', 'eleven_v4/text-to-speech', { prompt: 'Welcome.', requirements: { voice_id: 'voice-1' } }],
    ['audio-transcribe', 'paraformer-v2', { inputs: { audios: ['https://example.invalid/recording.wav'] } }],
  ] as const) {
    const request = { operation, original_request: 'Process this audio request', ...input };
    const plan = await selectionPlan(configured, request);
    assert.deepEqual(plan.candidates.map(candidate => candidate.model), [expected]);
    assert.equal(plan.candidates[0]?.rejection, undefined);
    for (const model of cloningIds) {
      const explicit = await selectionPlan(configured, { ...request, model });
      assert.equal(explicit.policy, 'off');
      assert.deepEqual(explicit.candidates, []);
      assert.deepEqual(explicit.excluded.map(candidate => candidate.model), [model]);
    }
  }
});

test('cloning models and their family aliases are absent from live and offline model discovery', async () => {
  const client = new AihubmaxClient(config);
  client.listLiveModels = async () => new Map([...cloningIds, 'eleven_v4/text-to-speech', 'paraformer-v2'].map(id => [id, { id }]));
  client.getPricing = async () => ({
    models: new Map([...cloningIds, 'eleven_v4/text-to-speech', 'paraformer-v2'].map(id => [id, { model_name: id, enable_groups: ['auto'] }])),
    groupRatio: { auto: 1 },
  });
  const live = await models(client, 'audio');
  assert.equal(live.status, 'ok');
  assert.deepEqual(live.models.map(row => row.model), ['eleven_v4/text-to-speech', 'paraformer-v2']);
  client.listLiveModels = async () => { throw new Error('Offline fixture'); };
  const offline = await models(client, 'audio');
  assert.equal(offline.status, 'availability_unknown');
  if ('catalog_only' in offline) {
    assert.ok(offline.catalog_only.every(row => !cloningModels.includes(row.model)));
  }
  for (const model of cloningIds) await assert.rejects(() => describe(model), /no cloning API is enabled/);
});

test('direct generation rejects cloning before network calls or task creation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'aihub-no-cloning-'));
  const list = t.mock.method(AihubmaxClient.prototype, 'listLiveModels', async () => { throw new Error('Unexpected model lookup'); });
  const submit = t.mock.method(AihubmaxClient.prototype, 'submitV3Task', async () => { throw new Error('Unexpected generation'); });
  try {
    for (const model of cloningIds) {
      await assert.rejects(generate(config, {
        media: 'audio',
        model,
        params: { audio_url: 'https://example.invalid/reference.wav' },
        outputDir: join(directory, 'output'),
        waitSeconds: 0,
      }), /no cloning API is enabled/);
    }
    assert.equal(list.mock.callCount(), 0);
    assert.equal(submit.mock.callCount(), 0);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
