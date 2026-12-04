import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionPlan } from '../src/selection.js';
import { describe, validateGeneration } from '../src/models.js';
import type { LoadedConfig } from '../src/config.js';
import { ELEVEN_AUDIO_MODELS, ELEVEN_DIALOGUE_MODELS, elevenAudioParameters } from '../src/elevenlabs.js';

const cfg = (models?: string[]): LoadedConfig => ({
  skill: 'aihub-audio', apiKey: 'fixture', baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  speech: { defaultVoiceId: 'MiniMax-only', source: 'fixture' },
  modelSelection: { policy: 'auto', models, sources: {} },
});
const inputs = [
  { text: '你好 👋', voice_id: 'existing-public-id' },
  { text: '欢迎！', voice_id: 'existing-private-id' },
  { text: '再见', voice_id: 'existing-public-id' },
];
const request = { operation: 'audio-dialogue', original_request: '按顺序用这些音色读出台词', requirements: { inputs } };
const validate = (model: string, params: Record<string, unknown>) => validateGeneration('audio', model, params);

test('Dialogue maps ordered inputs without a prompt, MiniMax voice, or splitting and uses V3 default', async () => {
  assert.equal((await selectionPlan(cfg(), request)).candidates[0]?.model, 'eleven_v4/text-to-dialogue');
  for (const model of ELEVEN_DIALOGUE_MODELS) {
    const plan = await selectionPlan(cfg(), { ...request, model });
    assert.equal(plan.source, 'user');
    assert.equal(plan.policy, 'off');
    assert.equal(plan.candidates[0]?.rejection, undefined);
    assert.deepEqual(plan.candidates[0]?.params, { inputs });
    assert.deepEqual(plan.request.requirements, request.requirements);
    assert.equal((await describe(model)).protocol, 'v3-async-task');
    assert.match((await selectionPlan(cfg(), { ...request, model, prompt: 'Do not discard me' })).candidates[0]?.rejection ?? '', /prompt/);
    assert.equal((await selectionPlan(cfg(), { operation: 'audio-tts', original_request: 'Read', prompt: 'Hello', model })).candidates.length, 0);
  }
  for (const model of ['paraformer-v2', 'eleven_v4/text-to-speech']) {
    assert.equal((await selectionPlan(cfg(), { ...request, model })).candidates.length, 0);
  }
});

test('retired /e/v1 Eleven IDs explain V3 migration without rewriting personal model order', async () => {
  const retired = ['eleven-v4', 'eleven-v4-turbo', 'eleven-v4-text-to-speech', 'eleven-v4-text-to-dialogue', 'eleven-v4-text-to-dialogue-custom-voice'];
  for (const model of retired) {
    await assert.rejects(() => describe(model), /8\.0\.0 退役.*V3/);
    await assert.rejects(() => validate(model, { text: 'Hello' }), /8\.0\.0 退役.*V3/);
    const plan = await selectionPlan(cfg(), { ...request, model });
    assert.deepEqual(plan.candidates, []);
    assert.equal(plan.excluded[0]?.model, model);
    assert.match(plan.excluded[0]?.reason ?? '', /V3 模型/);
  }
  const personal = [...retired, 'paraformer-v2', 'eleven_v4/text-to-dialogue'];
  const config = cfg(personal);
  const before = JSON.stringify(config);
  const planned = await selectionPlan(config, request);
  assert.deepEqual(planned.candidates.map(c => c.model), ['eleven_v4/text-to-dialogue']);
  assert.equal(JSON.stringify(config), before);
});

test('Dialogue preserves long Unicode text and bounds distinct voices rather than turns', async () => {
  for (const model of ELEVEN_DIALOGUE_MODELS) {
    await validate(model, { inputs: [{ text: '👋'.repeat(2001), voice_id: 'v' }] });
    await validate(model, { inputs: Array.from({ length: 20 }, (_, i) => ({ text: 'a', voice_id: `v${i % 10}` })) });
    for (const bad of [
      [], [{ text: '', voice_id: 'v' }], [{ text: 'hi' }], [{ voice_id: 'v' }],
      [{ text: 'hi', voice_id: '' }], [{ text: 'hi', voice_id: ' ' }], [{ text: 'hi', voice: 'v' }],
      Array.from({ length: 11 }, (_, i) => ({ text: 'hi', voice_id: `v${i}` })),
    ]) {
      await assert.rejects(() => validate(model, { inputs: bad }), /inputs/);
    }
  }
});

test('V3 Eleven audio helpers preserve zero/false and strip explicit null controls', async () => {
  for (const model of ELEVEN_AUDIO_MODELS) {
    const dialogue = ELEVEN_DIALOGUE_MODELS.has(model);
    const base = dialogue ? { inputs } : { text: 'Hello', voice_id: 'existing-id' };
    const settingsKey = dialogue ? 'settings' : 'voice_settings';
    const contextKey = dialogue ? 'future_text' : 'next_text';
    const nested = { stability: 0, [dialogue ? 'similarity' : 'similarity_boost']: 0, clone_strength: 0 };
    const controls = {
      [settingsKey]: nested, seed: 0, timestamps: false, language_code: 'xx',
      apply_text_normalization: 'off', previous_text: '👋'.repeat(101), [contextKey]: 'x'.repeat(101),
    };
    await validate(model, { ...base, ...controls });
    const nulls = { [settingsKey]: null, seed: null, language_code: null, previous_text: null, [contextKey]: null };
    assert.deepEqual(elevenAudioParameters(model, { ...base, ...controls, ...nulls }), {
      ...base, timestamps: false, apply_text_normalization: 'off',
    });
  }
});
