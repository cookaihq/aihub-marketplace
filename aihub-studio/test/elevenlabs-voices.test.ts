import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, resolveConfiguration } from '../src/config.js';
import { selectionPlan } from '../src/selection.js';
import { elevenPresetVoices, loadVoiceLibrary } from '../src/voiceLibrary.js';

test('ElevenLabs voice and favorites use audio layers, support explicit empty favorites and keep selection separate from dialogue', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-eleven-voices-'));
  const project = join(dir, 'project');
  const home = join(dir, 'home');
  await mkdir(project);
  await mkdir(join(home, '.config', 'aihub-studio'), { recursive: true });
  const globalFile = join(home, '.config', 'aihub-studio', '.env');
  const local = join(project, '.env.local.aihub-studio');
  await writeFile(globalFile, 'AIHUB_API_KEY=fixture\nAIHUB_ELEVENLABS_DEFAULT_VOICE_ID=global-voice\nAIHUB_ELEVENLABS_FAVORITE_VOICE_IDS=["global-voice"]\n');
  await writeFile(local, 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID=project-voice\nAIHUB_ELEVENLABS_FAVORITE_VOICE_IDS=[]\nAIHUB_ELEVENLABS_VOICE_CLONE_MODEL=retired invalid value\n');
  const options = { cwd: project, homeDirectory: home, env: {}, skill: 'aihub-audio' };
  try {
    const cfg = loadConfig(options);
    assert.equal(cfg.elevenlabs?.defaultVoiceId, 'project-voice');
    assert.deepEqual(cfg.elevenlabs?.favoriteVoiceIds, []);
    assert.equal(cfg.elevenlabs?.sources.AIHUB_ELEVENLABS_DEFAULT_VOICE_ID, local);
    assert.equal(Object.hasOwn(cfg.elevenlabs!, 'cloneModel'), false);
    assert.equal(Object.hasOwn(resolveConfiguration(options).inspection.fields, 'AIHUB_ELEVENLABS_VOICE_CLONE_MODEL'), false);
    const request = { operation: 'audio-tts', original_request: 'Read aloud', prompt: 'Hello' };
    const speech = (await selectionPlan(cfg, request)).candidates[0]!;
    assert.equal(speech.model, 'eleven_v4/text-to-speech');
    assert.deepEqual(speech.params, { text: 'Hello', voice_id: 'project-voice' });
    assert.equal((await selectionPlan(cfg, { ...request, requirements: { voice_id: 'explicit' } })).candidates[0]?.params?.voice_id, 'explicit');
    assert.match((await selectionPlan(cfg, { ...request, requirements: { voice_id: '' } })).candidates[0]?.rejection ?? '', /voice_id/);
    const inputs = [{ text: 'One', voice_id: 'A' }, { text: 'Two', voice_id: 'B' }];
    assert.deepEqual((await selectionPlan(cfg, { operation: 'audio-dialogue', original_request: 'A dialogue', requirements: { inputs } })).candidates[0]?.params, { inputs });
    assert.equal(loadConfig({ ...options, skill: 'aihub-image' }).elevenlabs, undefined);
    const isolated = loadConfig({ ...options, useGlobalConfig: false, env: { AIHUB_API_KEY: 'fixture' } });
    assert.equal(isolated.elevenlabs?.defaultVoiceId, 'project-voice');
    await writeFile(local, 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID=\n');
    assert.equal(loadConfig(options).elevenlabs?.defaultVoiceId, 'global-voice');
    assert.deepEqual(loadConfig(options).elevenlabs?.favoriteVoiceIds, ['global-voice']);
    for (const value of ['{}', '["a","a"]', '[""]', 'bad']) {
      await writeFile(local, 'AIHUB_ELEVENLABS_FAVORITE_VOICE_IDS=' + value + '\n');
      assert.throws(() => loadConfig(options), /expected_json_array/);
    }
    assert.throws(() => resolveConfiguration({ ...options, skill: 'aihub-document' }), /valid caller/);
    assert.throws(() => resolveConfiguration({ ...options, skill: 'aihub-understanding' }), /valid caller/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ElevenLabs V3 directory uses POST /v3/task/submit with elevenlabs/public-voices and preserves metadata', async () => {
  const raw = [{ voice_id: 'v1', name: 'Narrator', languages: ['en', 'zh'], category: ['narration'], preview_url: 'https://storage.googleapis.com/sample.mp3', description: 'Warm' }];
  const rows = elevenPresetVoices(raw);
  assert.deepEqual(rows[0]?.languages, ['en', 'zh']);
  assert.deepEqual(rows[0]?.tag_list, ['narration']);
  assert.equal(rows[0]?.voice_name, 'Narrator');
  assert.equal(rows[0]?.sample_audio, raw[0]!.preview_url);
  const origFetch = globalThis.fetch;
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify({
      task_id: 'voices-0',
      model: 'elevenlabs/public-voices',
      status: 'SUCCESS',
      data: { voices: raw, total: 1, limit: 500, offset: 0, has_more: false, next_offset: null },
    }), { headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const result = await loadVoiceLibrary({ cwd: process.cwd(), useGlobalConfig: false, env: { AIHUB_API_KEY: 'fixture' } }, 'elevenlabs');
    assert.deepEqual(result, rows);
    assert.deepEqual(requests, [{ path: '/v3/task/submit', body: { model: 'elevenlabs/public-voices', input: { limit: 500, offset: 0 } } }]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('ElevenLabs full preset directory supports 15450 entries without truncation', () => {
  const rows = Array.from({ length: 15450 }, (_, index) => ({ voice_id: 'voice-' + index, name: 'Preset ' + index, languages: ['zh', 'en'], category: ['high_quality'] }));
  const voices = elevenPresetVoices(rows);
  assert.equal(voices.length, rows.length);
  assert.equal(voices.at(-1)?.voice_id, 'voice-15449');
});
