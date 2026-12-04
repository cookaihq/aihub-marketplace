import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { selectionPlan } from '../src/selection.js';
import { validateGeneration } from '../src/models.js';
import type { LoadedConfig } from '../src/config.js';
import { fixtureTransport } from './fixture-transport.js';

const cfg = (models?: string[]): LoadedConfig => ({
  skill: 'aihub-audio', apiKey: 'fixture', baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' }, modelSelection: { policy: 'auto', models, sources: {} },
});

test('V3 Speech variants require existing voice IDs and support nested controls', async () => {
  const validate = (model: string, params: Record<string, unknown>) => validateGeneration('audio', model, { text: 'Hello', ...params });
  for (const model of ['eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech']) {
    await assert.rejects(() => validate(model, {}), /voice_id.*required/);
    await assert.rejects(() => validate(model, { voice: 'Rachel' }), /voice_id/);
    const requirements = { voice_id: 'existing-id', voice_settings: { clone_strength: 0 } };
    await validate(model, { ...requirements, enable_safety_checker: null });
    const plan = await selectionPlan(cfg(), { operation: 'audio-tts', original_request: 'Use my existing voice', model, prompt: 'Hello', requirements });
    assert.equal(plan.candidates[0]?.rejection, undefined);
    assert.deepEqual(plan.candidates[0]?.params, { text: 'Hello', ...requirements });
    await validate(model, { voice_id: 'existing-id', text: '👋'.repeat(10000), previous_text: 'context', voice_settings: { similarity_boost: 0 }, seed: 0 });
  }
});

test('Scribe V3 maps audio_url cleanly, rejects source_url migration and multi-audio inputs', async () => {
  const request = {
    operation: 'audio-transcribe',
    original_request: 'Transcribe with Scribe V3',
    inputs: { audios: ['https://fixtures.invalid/audio.mp3'] },
    requirements: { diarize: true, tag_audio_events: true },
  };
  const plan = await selectionPlan(cfg(['scribe_v3/speech-to-text']), request);
  assert.deepEqual(plan.candidates.map(c => c.model), ['scribe_v3/speech-to-text']);
  assert.equal(plan.candidates[0]?.rejection, undefined);
  assert.equal(plan.candidates[0]?.transcription, undefined);
  assert.deepEqual(plan.candidates[0]?.params, { audio_url: request.inputs.audios[0], ...request.requirements });
  await assert.rejects(() => validateGeneration('audio', 'scribe_v3/speech-to-text', { source_url: 'https://fixtures.invalid/a.mp3' }), /audio_url/);
  assert.ok((await selectionPlan(cfg(), { ...request, model: 'scribe_v3/speech-to-text', inputs: { audios: ['a.wav', 'b.wav'] } })).candidates[0]?.rejection);
});

test('packaged V3 CLI handles Scribe V3, elevenlabs/public-voices pagination, error.hint and recovery without replay', async () => {
  const exec = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), 'aihub-relay-'));
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  const catalogueOffsets: number[] = [];
  let errorCode: string | undefined;
  let taskFailure = false;
  const transcript = {
    text: 'Hello',
    words: [{ text: 'Hello', start: 0, end: 0.3, speaker_id: 'speaker_0', type: 'word' }],
  };
  const optionError = () => ({
    code: errorCode,
    type: 'invalid_request_error',
    message: 'Requested controls are unavailable',
    hint: { reason: 'try_adjusting_parameters', omit_params: ['timestamps'], adjust_params: { voice_settings: { stability: 0.5 } } },
  });
  const liveIds = ['scribe_v3/speech-to-text', 'eleven_v4/text-to-speech', 'eleven_v4_turbo/text-to-speech', 'elevenlabs/public-voices'];
  const server = createServer(async (req, res) => {
    const json = (data: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    assert.equal(req.headers.authorization, 'Bearer offline-relay');
    if (req.url === '/v1/models') return json({ data: liveIds.map(id => ({ id })) });
    if (req.url === '/api/pricing') {
      return json({ data: liveIds.map(model_name => ({ model_name, enable_groups: ['auto', 'cheap'] })), group_ratio: { auto: 1, cheap: 0.6 } });
    }
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(parts).toString()) as { model: string; input: Record<string, unknown> };
      if (body.model === 'elevenlabs/public-voices') {
        const limit = Number(body.input.limit ?? 500);
        const offset = Number(body.input.offset ?? 0);
        catalogueOffsets.push(offset);
        const total = 1200;
        const count = Math.min(limit, Math.max(0, total - offset));
        const nextOffset = offset + count < total ? offset + count : null;
        return json({
          task_id: `voices-${offset}`,
          model: body.model,
          status: 'SUCCESS',
          data: {
            voices: Array.from({ length: count }, (_, idx) => ({
              voice_id: `voice-${offset + idx}`,
              name: `Voice ${offset + idx}`,
              description: 'full metadata',
              preview_url: 'https://fixtures.invalid/preview.mp3',
              languages: ['en'],
              notice_period_days: 730,
            })),
            total, limit, offset,
            has_more: nextOffset !== null,
            next_offset: nextOffset,
          },
        });
      }
      posts.push(body);
      if (errorCode && !taskFailure) return json({ error: optionError() }, 422);
      return json({ task_id: `relay-${posts.length}`, model: body.model, status: 'IN_PROGRESS' });
    }
    if (req.url?.startsWith('/v3/task/')) {
      const id = decodeURIComponent(req.url.split('/').at(-1)!);
      const idx = Number(id.split('-').at(-1)) - 1;
      const model = posts[idx]?.model;
      return json({
        task_id: id,
        model,
        status: taskFailure ? 'FAILURE' : 'SUCCESS',
        ...(taskFailure
          ? { fail_reason: 'Requested controls are unavailable', error: optionError() }
          : { data: transcript }),
      });
    }
    return json({ error: 'Unexpected path' }, 404);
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
          AIHUB_API_KEY: 'offline-relay',
          AIHUB_AUDIO_MODELS: 'eleven_v4/text-to-speech,eleven_v4_turbo/text-to-speech',
        },
        timeout: 90_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      return JSON.parse(stdout);
    } catch (error) {
      const { stdout } = error as { stdout?: string };
      if (!stdout) throw error;
      return JSON.parse(stdout);
    }
  };
  try {
    const voices = await call('voices');
    assert.equal(voices.voices.length, 1200);
    assert.equal(voices.voices[1199].notice_period_days, 730);
    assert.equal(posts.length, 0);
    assert.deepEqual(catalogueOffsets, [0, 500, 1000]);

    const requestFile = join(dir, 'request.json');
    await writeFile(requestFile, JSON.stringify({
      operation: 'audio-transcribe',
      original_request: 'Transcribe without splitting',
      model: 'scribe_v3/speech-to-text',
      inputs: { audios: ['https://fixtures.invalid/a.mp3'] },
      requirements: { diarize: true },
    }));
    const start = await call('run', '--request-file', requestFile, '--output-dir', dir);
    assert.equal(start.status, 'submitted', JSON.stringify(start));
    const count = posts.length;
    const done = await call('continue', '--record', start.run_record, '--wait-seconds', '0');
    assert.equal(done.status, 'delivered', JSON.stringify(done));
    assert.equal(done.result.text, 'Hello');
    assert.equal((await call('continue', '--record', start.run_record, '--wait-seconds', '0')).status, 'delivered');
    assert.equal(posts.length, count);

    for (const code of ['requested_options_unavailable', 'unsupported_parameters']) {
      for (const remoteFailure of [false, true]) {
        errorCode = code;
        taskFailure = remoteFailure;
        await writeFile(requestFile, JSON.stringify({
          operation: 'audio-tts',
          original_request: 'Keep timestamps',
          prompt: 'Hello',
          requirements: { voice_id: 'existing-id', timestamps: true, voice_settings: { clone_strength: 0 } },
        }));
        const before: number = posts.length;
        let failed = await call('run', '--request-file', requestFile, '--output-dir', dir);
        if (remoteFailure) failed = await call('continue', '--record', failed.run_record, '--wait-seconds', '0');
        assert.equal(posts.length, before + 1, 'option errors must not submit a replacement model');
        assert.equal(failed.status, 'failed');
        const detail = remoteFailure ? failed.result.error : failed.result.failure.details;
        assert.deepEqual(detail.hint?.omit_params, ['timestamps']);
        assert.equal(posts.at(-1)?.input.timestamps, true);
        await call('continue', '--record', failed.run_record, '--wait-seconds', '0');
        assert.equal(posts.length, before + 1);
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
