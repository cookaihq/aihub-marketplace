import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, validateGeneration } from '../src/models.js';
import { selectionPlan } from '../src/selection.js';
import { ELEVEN_AUDIO_MODELS, ELEVEN_SPEECH_MODELS } from '../src/elevenlabs.js';
import { result } from '../src/workflow.js';
import type { Job } from '../src/state.js';
import type { LoadedConfig } from '../src/config.js';
import { fixtureTransport } from './fixture-transport.js';

const audio_url = 'https://fixtures.invalid/audio.wav';
const cfg: LoadedConfig = {
  skill: 'aihub-audio',
  apiKey: 'fixture',
  baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
};

test('V3 task result projection preserves data, usage and entities cleanly', () => {
  const task = {
    id: 'saved-v3',
    task_id: 'saved-v3',
    status: 'SUCCESS' as const,
    usage: { credits_reserved: 0 },
    data: { text: 'Hello transcript', words: [{ text: 'Hello', start: 0, end: 0.3 }] },
  };
  const job: Job = {
    schema_version: 1,
    protocol: 'v3-async-task',
    local_id: 'saved',
    created_at: 'now',
    updated_at: 'now',
    skill: 'aihub-audio',
    media: 'audio',
    model: 'scribe_v3/speech-to-text',
    service_url: cfg.baseUrl,
    credential_id: 'fixture',
    output_dir: 'fixture',
    files: [],
    failed: [],
    submission: { state: 'known', task },
  };
  const out = result(job, 'saved');
  assert.equal(out.task_id, 'saved-v3');
  assert.deepEqual(out.usage, task.usage);
});

test('renamed legacy fields explain migration clearly before selection fails', async () => {
  for (const model of ELEVEN_AUDIO_MODELS) {
    const speech = ELEVEN_SPEECH_MODELS.has(model);
    const operation = speech ? 'audio-tts' : 'audio-dialogue';
    const base = speech ? { text: 'Hi', voice_id: 'v' } : { inputs: [{ text: 'Hi', voice_id: 'v' }] };
    await assert.rejects(() => validateGeneration('audio', model, { ...base, voice: 'Rachel' }), /voice_id/);
    const planned = await selectionPlan(cfg, {
      operation,
      model,
      original_request: 'Keep controls',
      ...(speech ? { prompt: 'Hi' } : {}),
      requirements: { ...(speech ? { voice_id: 'v' } : base), voice: 'Rachel' },
    });
    assert.match(planned.candidates[0]?.rejection ?? '', /voice_id/);
  }
  await assert.rejects(() => validateGeneration('audio', 'scribe_v3/speech-to-text', { source_url: audio_url }), /audio_url/);
  await assert.rejects(() => validateGeneration('audio', 'music_v2_5/music', { prompt: 'Piano', duration: 60 }), /music_length_ms/);
});

test('V3 ElevenLabs models describe cleanly via Route C fallback index', async () => {
  for (const model of [
    'eleven_v4/text-to-speech',
    'eleven_v4_turbo/text-to-speech',
    'eleven_v4/text-to-dialogue',
    'scribe_v3/speech-to-text',
    'eleven_text_to_sound_v3/sound-generation',
    'audio-isolation',
    'eleven_multilingual_sts_v2/speech-to-speech',
    'dubbing',
    'music_v2_5/music',
  ]) {
    const info = await describe(model);
    assert.equal(info.protocol, 'v3-async-task');
    assert.equal(info.endpoint, 'POST /v3/task/submit');
  }
});

test('V3 CLI handles Scribe V3 transcription and stops fallback on audio_voice_unavailable', async () => {
  const exec = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), 'aihub-gateway-contract-'));
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  const transcript = {
    text: 'Hi ',
    words: [
      { text: 'Hi', start: 0, end: 0.3, type: 'word', speaker_id: 'agent' },
      { text: ' ', start: 0.3, end: 0.3, type: 'spacing', speaker_id: 'customer' },
    ],
  };
  const liveIds = ['scribe_v3/speech-to-text', ...ELEVEN_SPEECH_MODELS];
  const server = createServer(async (req, res) => {
    const json = (data: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.url === '/v1/models') return json({ data: liveIds.map(id => ({ id })) });
    if (req.url === '/api/pricing') {
      return json({ data: liveIds.map(model_name => ({ model_name, enable_groups: ['auto'] })), group_ratio: { auto: 1 } });
    }
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      const buffers: Buffer[] = [];
      for await (const buffer of req) buffers.push(Buffer.from(buffer));
      const body = JSON.parse(Buffer.concat(buffers).toString()) as { model: string; input: Record<string, unknown> };
      posts.push(body);
      return json({ task_id: `contract-${posts.length}`, model: body.model, status: 'IN_PROGRESS' });
    }
    if (req.url?.startsWith('/v3/task/')) {
      const index = Number(req.url.split('-').at(-1)) - 1;
      const model = posts[index]?.model;
      return json({
        task_id: `contract-${index + 1}`,
        model,
        status: index === 0 ? 'SUCCESS' : 'FAILURE',
        ...(index === 0
          ? { data: transcript }
          : { fail_reason: 'Voice is unavailable', error: { code: 'audio_voice_unavailable', message: 'Voice is unavailable' } }),
      });
    }
    return json({ error: 'Unexpected route' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const call = async (...args: string[]) => {
    try {
      const { stdout } = await exec(process.execPath, [resolve('scripts/aihub.mjs'), ...args, '--skill', 'aihub-audio', '--no-global-config'], {
        cwd: dir,
        env: {
          ...process.env,
          ...fixtureTransport(`http://127.0.0.1:${address.port}`),
          AIHUB_API_KEY: 'offline-contract',
          AIHUB_AUDIO_MODELS: [...ELEVEN_SPEECH_MODELS].join(','),
        },
        timeout: 45_000,
      });
      return JSON.parse(stdout);
    } catch (error) {
      const { stdout } = error as { stdout?: string };
      if (!stdout) throw error;
      return JSON.parse(stdout);
    }
  };
  try {
    const requestFile = join(dir, 'request.json');
    await writeFile(requestFile, JSON.stringify({
      operation: 'audio-transcribe',
      original_request: 'Transcribe with Scribe V3',
      model: 'scribe_v3/speech-to-text',
      inputs: { audios: [audio_url] },
      requirements: { diarize: true },
    }));
    const start = await call('run', '--request-file', requestFile, '--output-dir', dir);
    assert.equal(start.status, 'submitted', JSON.stringify(start));
    assert.deepEqual(posts[0], { model: 'scribe_v3/speech-to-text', input: { audio_url, diarize: true } });
    const done = await call('continue', '--record', start.run_record, '--wait-seconds', '0');
    assert.equal(done.status, 'delivered', JSON.stringify(done));
    assert.equal(done.result.text, 'Hi ');
    assert.equal((await call('continue', '--record', start.run_record, '--wait-seconds', '0')).status, 'delivered');
    assert.equal(posts.length, 1, 'continuing a saved task never replays POST');

    await writeFile(requestFile, JSON.stringify({
      operation: 'audio-tts',
      original_request: 'Use this voice',
      prompt: 'Hi',
      requirements: { voice_id: 'unavailable' },
    }));
    const ttsStart = await call('run', '--request-file', requestFile, '--output-dir', dir);
    const failed = await call('continue', '--record', ttsStart.run_record, '--wait-seconds', '0');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.result.error.code, 'audio_voice_unavailable');
    assert.equal(posts.length, 2, 'invalid voice must not try the next configured model');
    await call('continue', '--record', ttsStart.run_record, '--wait-seconds', '0');
    assert.equal(posts.length, 2);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
