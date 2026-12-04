import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { loadConfig, type LoadedConfig } from '../src/config.js';
import { selectionPlan } from '../src/selection.js';
import { speechParameters, MINIMAX_DEFAULT_VOICE_KEY as KEY } from '../src/speech.js';
import { readSettings } from '../src/agentDefaults.js';
import { loadVoiceLibrary, presetVoices } from '../src/voiceLibrary.js';
import { generate } from '../src/workflow.js';
import { startRun, continueRun } from '../src/runs.js';

test('default voice follows audio layers with blank fallback and other caller isolation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'speech-config-'));
  try {
    const user = join(dir, 'user');
    const project = join(dir, 'project');
    await mkdir(project);
    const folder = join(user, '.config', 'aihub-studio');
    const paths = [
      join(project, '.env.local.aihub-studio'),
      join(project, '.env.aihub-studio'),
      join(project, '.env.local'),
      join(project, '.env'),
      join(folder, 'aihub-audio', '.env.local'),
      join(folder, 'aihub-audio', '.env'),
      join(folder, '.env.local'),
      join(folder, '.env'),
      join(user, '.config', 'aihub-audio', '.env'),
    ];
    for (const [i, path] of paths.entries()) {
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, `${KEY}=voice-${i}\n`);
    }
    const options = { skill: 'aihub-audio', cwd: project, homeDirectory: user, env: { AIHUB_API_KEY: 'fixture' } };
    assert.equal(loadConfig({ ...options, env: { ...options.env, [KEY]: 'process-voice' } }).speech?.defaultVoiceId, 'process-voice');
    assert.equal(loadConfig({ ...options, skill: 'aihub-image' }).speech, undefined);
    for (const [i, path] of paths.entries()) {
      assert.deepEqual(loadConfig(options).speech, { defaultVoiceId: `voice-${i}`, source: path });
      await writeFile(path, `${KEY}=" "\n`);
    }
    assert.equal(loadConfig(options).speech, undefined);
    await writeFile(paths[7]!, `${KEY}=global\n`);
    assert.equal(loadConfig({ ...options, useGlobalConfig: false }).speech, undefined);
    assert.equal(loadConfig({ ...options, env: { ...options.env, [KEY]: 'Chinese (Mandarin)_Warm_Girl' } }).speech?.defaultVoiceId, 'Chinese (Mandarin)_Warm_Girl');
    for (const value of [' leading', 'trailing ', 'x\u0001', 'x'.repeat(513)]) {
      assert.throws(() => loadConfig({ ...options, env: { ...options.env, [KEY]: value } }), /expected_voice_id/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const config = (baseUrl = 'https://fixture.invalid', voice = 'chosen'): LoadedConfig => ({
  skill: 'aihub-audio',
  baseUrl,
  apiKey: 'fixture',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { policy: 'auto', models: ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech'], sources: {} },
  ...(voice ? { speech: { defaultVoiceId: 'minimax-legacy-voice', source: 'fixture' }, elevenlabs: { defaultVoiceId: voice, favoriteVoiceIds: [], sources: { AIHUB_ELEVENLABS_DEFAULT_VOICE_ID: 'fixture' } } } : {}),
});
const request = { operation: 'audio-tts', original_request: 'Read this sentence', prompt: 'Read this sentence' };

test('plans freeze ElevenLabs default voice while preserving explicit voice and legacy MiniMax helper semantics', async () => {
  const requirements = { voice_settings: { stability: 0.7 } };
  const plan = await selectionPlan(config(), { ...request, requirements });
  assert.equal(plan.candidates.length, 2);
  for (const candidate of plan.candidates) {
    assert.equal(candidate.params?.voice_id, 'chosen');
    assert.deepEqual(candidate.params?.voice_settings, requirements.voice_settings);
  }
  const explicit = { voice_id: 'custom-voice', voice_settings: { stability: 0.5 } };
  assert.equal((await selectionPlan(config(), { ...request, requirements: explicit })).candidates[0]?.params?.voice_id, 'custom-voice');
  // Legacy MiniMax speechParameters helper stays intact for non-destructive backwards compatibility.
  assert.deepEqual(speechParameters('speech-2.8-hd', { voice_setting: { speed: 1.1 } }, 'default'), { voice_setting: { speed: 1.1, voice_id: 'default' } });
  for (const value of [null, [], '', { voice_id: '' }, { voice_id: null }]) {
    const params = { voice_setting: value };
    assert.equal(speechParameters('speech-2.8-hd', params, 'default'), params);
  }
  const params = { prompt: 'hello' };
  assert.equal(speechParameters('paraformer-v2', params, 'default'), params);
});

test('V3 generation uses default voice and continuing frozen candidates never adds a new one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'speech-run-'));
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  const paths: string[] = [];
  const server = createServer(async (req, res) => {
    paths.push(req.url!);
    const json = (data: unknown) => res.end(JSON.stringify(data));
    if (req.url === '/v1/models') return json({ data: ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech'].map(id => ({ id })) });
    if (req.url === '/api/pricing') {
      return json({ data: ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech'].map(model_name => ({ model_name, enable_groups: ['auto'] })), group_ratio: { auto: 1 } });
    }
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { model: string; input: Record<string, unknown> };
      posts.push(body);
      return json({ task_id: body.model, status: 'SUBMITTED', model: body.model });
    }
    if (req.url === '/v3/task/eleven_v4%2Ftext-to-speech') {
      return json({ task_id: 'eleven_v4/text-to-speech', status: 'FAILURE', error: { code: 'model_unavailable' } });
    }
    res.writeHead(404);
    json({ error: { message: 'Unexpected path' } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const started = await generate(config(base), { media: 'audio', model: 'eleven_v4/text-to-speech', params: { text: 'Hi', voice_settings: { stability: 0.7 } }, outputDir: dir, waitSeconds: 0 });
    assert.equal(started.status, 'submitted');
    assert.equal(posts[0]?.input.voice_id, 'chosen');
    const original = await startRun(config(base, 'frozen'), request, dir, 0);
    assert.equal(original.status, 'submitted');
    const saved = await readFile(original.run_record as string, 'utf8');
    await continueRun(config(base, 'changed-later'), original.run_record as string, 0);
    assert.equal(posts.at(-1)?.model, 'eleven_v4_turbo/text-to-speech');
    assert.equal(posts.at(-1)?.input.voice_id, 'frozen');
    assert(!saved.includes('changed-later'));
    assert(paths.includes('/v1/models'));
    assert(!paths.some(path => path.includes('/e/v1')));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('favorites preserve other settings and reject malformed preference data', () => {
  const settings = { other: { keep: true }, default_skill_reminders: { version: 1, agents: [] }, audio: { unrelated: 42, minimax_speech: { favorite_voice_ids: ['custom', 'builtin'] } } };
  assert.deepEqual(readSettings('unused', JSON.stringify(settings)), settings);
  for (const value of [null, 'voice', ['same', 'same'], [' leading'], ['x'.repeat(513)], Array.from({ length: 2001 }, (_, i) => `voice-${i}`)]) {
    assert.throws(() => readSettings('unused', JSON.stringify({ audio: { minimax_speech: { favorite_voice_ids: value } } })));
  }
});

test('MiniMax legacy voice catalog rejects /e/v1 cleanly without making network requests while presetVoices stays valid', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'speech-library-'));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('[]'); });
  try {
    const path = join(dir, '.config', 'aihub-studio', 'aihub-audio');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, '.env'), 'AIHUB_API_KEY=audio-credential');
    await assert.rejects(loadVoiceLibrary({ cwd: join(dir, 'project'), homeDirectory: dir, env: {} }, 'minimax'), /ElevenLabs/);
    assert.equal(calls, 0);
    assert.throws(() => presetVoices([{ id: 'internal-only' }]), /voice_id/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
