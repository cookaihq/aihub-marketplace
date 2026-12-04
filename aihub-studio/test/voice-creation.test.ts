import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { AihubmaxClient, type TaskResponse } from '../src/apiClient.js';
import type { LoadedConfig } from '../src/config.js';
import { describe, validateGeneration } from '../src/models.js';
import { selectionPlan } from '../src/selection.js';
import { generate, createVoice } from '../src/workflow.js';
import { readJob, writePrivateRecord } from '../src/state.js';
import { findTaskInfo, readTaskInfo, updateTaskInfo } from '../src/taskInfo.js';
import { VOICE_CREATE_MODEL as CREATE, VOICE_DESIGN_MODEL as DESIGN } from '../src/elevenlabs.js';
import { SAVE_VOICE_ID_NOTICE, voiceDesign } from '../src/voiceCreation.js';

const description = '自然、温暖、清晰的成年中文旁白声音，适合长篇知识讲解。';
const cfg: LoadedConfig = {
  skill: 'aihub-audio',
  apiKey: 'offline-fixture',
  baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { policy: 'auto', sources: {} },
};
const selection = (task = 'design-1') => ({
  design_task_id: task,
  generated_voice_id: 'candidate-B',
  auditioned_generated_voice_ids: ['candidate-A', 'candidate-B', 'candidate-C'],
  user_confirmation: '已试听全部三个候选，选第二个，保存为温暖旁白。',
  voice_name: '温暖旁白',
  voice_description: description,
  labels: { language: 'zh', purpose: '' },
});

test('V3 Voice Design/Create contracts enforce alternatives and Unicode ranges', async () => {
  assert.equal((await describe(DESIGN)).endpoint, 'POST /v3/task/submit');
  assert.equal((await describe(CREATE)).endpoint, 'POST /v3/task/submit');
  const design = (params: Record<string, unknown>) => validateGeneration('audio', DESIGN, { voice_description: description, ...params });
  await design({ auto_generate_text: true, seed: 0 });
  await design({ text: '👋'.repeat(100), auto_generate_text: false });
  for (const fields of [{}, { auto_generate_text: true, text: '字'.repeat(100) }, { auto_generate_text: true, voice_description: ' '.repeat(20) }]) {
    await assert.rejects(() => design(fields));
  }
  const create = { voice_name: '旁白', voice_description: description, generated_voice_id: 'candidate-B' };
  await validateGeneration('audio', CREATE, { ...create, labels: { language: 'zh', empty: '' } });
  await validateGeneration('audio', CREATE, { voice_name: '旁白', voice_description: description, parent_task_id: 'design-1', preview_index: 1 });
  for (const fields of [{ voice_name: '  ' }, { generated_voice_id: '' }, { voice_description: ' '.repeat(20) }]) {
    await assert.rejects(() => validateGeneration('audio', CREATE, { ...create, ...fields }));
  }
});

test('Voice Design has its own operation; V3 defaults and explicit choices remain intact', async () => {
  const request = { operation: 'audio-voice-design', original_request: '设计自然中文旁白，先试听再选择', requirements: { voice_description: description, auto_generate_text: true } };
  const plan = await selectionPlan(cfg, request);
  assert.deepEqual(plan.candidates.map(c => c.model), [DESIGN]);
  assert.equal(plan.candidates[0]?.rejection, undefined);
  const custom = { ...cfg, modelSelection: { models: ['eleven_v4/text-to-speech'], policy: 'off' as const, sources: {} } };
  assert.deepEqual((await selectionPlan(custom, request)).candidates, [], 'never override a configured model list');
  assert.equal((await selectionPlan(custom, { ...request, model: DESIGN })).candidates[0]?.model, DESIGN);
  assert.equal((await selectionPlan(cfg, { operation: 'audio-tts', original_request: '朗读', prompt: '你好', requirements: { voice_id: 'saved-user-choice' } })).candidates[0]?.model, 'eleven_v4/text-to-speech');
  assert.equal((await selectionPlan(cfg, { operation: 'audio-dialogue', original_request: '对话', requirements: { inputs: [{ text: '你好', voice_id: 'saved-user-choice' }] } })).candidates[0]?.model, 'eleven_v4/text-to-dialogue');
  assert.equal((await selectionPlan(cfg, { operation: 'audio-transcribe', original_request: '转写', inputs: { audios: ['https://fixture.invalid/a.wav'] } })).candidates[0]?.model, 'paraformer-v2');
  await assert.rejects(() => selectionPlan(cfg, { ...request, operation: 'audio-voice-create' }), /Unsupported operation|operation/);
});

test('V3 Voice Design previews download; selection gate, free voice-create, recovery and full retention form one workflow', async t => {
  const root = resolve('tmp/voice-creation-tests');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'flow-'));
  const wav = Buffer.alloc(44 + 1600);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(1600, 40);
  const downloads: string[] = [];
  const server = createServer((req, res) => { downloads.push(req.url!); res.setHeader('Content-Type', 'audio/wav'); res.end(wav); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const rawDesign = {
    text: '欢迎收听'.repeat(30),
    previews: ['A', 'B', 'C'].map((id, i) => ({
      generated_voice_id: `candidate-${id}`,
      audio_url: `${base}/${id}.wav`,
      duration_secs: 0.1,
      media_type: 'audio/wav',
      language: i === 0 ? null : '',
      seed: 0,
    })),
    language: null,
    description: '',
    extra: { retained: true },
  };
  const rawVoice = { voice_id: 'saved-custom-id', name: '温暖旁白', category: 'generated', labels: {}, samples: null, sharing: null, settings: { stability: 0 }, extra: [] };
  let createStatus: 'SUCCESS' | 'IN_PROGRESS' | 'FAILURE' = 'SUCCESS';
  let createHasId = true;
  const posts: Array<{ model: string; input: Record<string, unknown> }> = [];
  const queries: string[] = [];
  t.mock.method(AihubmaxClient.prototype, 'listLiveModels', async () => new Map([DESIGN, CREATE].map(id => [id, { id }])));
  t.mock.method(AihubmaxClient.prototype, 'getPricing', async () => ({
    models: new Map([DESIGN, CREATE].map(id => [id, { model_name: id, enable_groups: ['auto'] }])),
    groupRatio: { auto: 1 },
  }));
  t.mock.method(AihubmaxClient.prototype, 'submitV3Task', async (model: string, input: Record<string, unknown>): Promise<TaskResponse> => {
    posts.push({ model, input });
    if (model === DESIGN) {
      return { id: 'design-1', task_id: 'design-1', model: DESIGN, status: 'SUCCESS', data: rawDesign, usage: { quantity: [...rawDesign.text].length, unit: 'character' } };
    }
    return {
      id: `create-${posts.length}`,
      task_id: `create-${posts.length}`,
      model: CREATE,
      status: createStatus,
      data: createStatus === 'SUCCESS' ? (createHasId ? rawVoice : { name: 'no ID', samples: [] }) : undefined,
      ...(createStatus === 'FAILURE' ? { fail_reason: 'custom voice capacity 30/30', error: { code: 'upstream_error', message: 'custom voice capacity 30/30' } } : {}),
      usage: { cost: 0 },
    };
  });
  let queried: TaskResponse;
  t.mock.method(AihubmaxClient.prototype, 'getTask', async (id: string) => { queries.push(id); return queried; });
  try {
    await assert.rejects(generate(cfg, { media: 'audio', model: CREATE, params: {}, outputDir: dir, waitSeconds: 0 }), /Direct Create generation is disabled/);
    assert.equal(posts.length, 0);
    const designed = await generate(cfg, { media: 'audio', model: DESIGN, params: { voice_description: description, auto_generate_text: true, seed: 0 }, outputDir: dir, waitSeconds: 0 });
    assert.equal(designed.status, 'delivered');
    assert.equal(posts.length, 1);
    assert.deepEqual(downloads.sort(), ['/A.wav', '/B.wav', '/C.wav']);
    const details = designed.voice_design as { previews: Array<Record<string, unknown>> };
    assert.equal(details.previews.length, 3);
    assert.ok(details.previews.every(p => p.file));
    const designRecord = String(designed.record);
    for (const invalid of [
      undefined,
      { ...selection(), user_confirmation: '' },
      { ...selection(), generated_voice_id: 'not-from-this-design' },
      { ...selection(), auditioned_generated_voice_ids: ['candidate-B'] },
      { ...selection(), auditioned_generated_voice_ids: ['candidate-A', 'candidate-A', 'candidate-B'] },
      { ...selection(), design_task_id: 'another-task' },
      { ...selection(), labels: { number: 5 } },
    ]) {
      await assert.rejects(createVoice(cfg, designRecord, invalid, 0));
    }
    assert.equal(posts.length, 1, 'invalid selections cannot submit Create');

    const created = await createVoice(cfg, designRecord, selection(), 0);
    assert.equal(created.status, 'delivered');
    assert.equal(posts.length, 2);
    assert.equal(posts[1]?.model, CREATE);
    assert.equal(posts[1]?.input.generated_voice_id, 'candidate-B');
    assert.equal(posts[1]?.input.user_confirmation, undefined);
    assert.equal(created.voice_id, rawVoice.voice_id);
    assert.equal(created.user_notice, SAVE_VOICE_ID_NOTICE);
    const files = created.files as Array<{ path: string }>;
    assert.deepEqual(JSON.parse(await readFile(files.find(f => f.path.endsWith('.json'))!.path, 'utf8')), rawVoice);
    assert.match(await readFile(files.find(f => f.path.endsWith('.md'))!.path, 'utf8'), /平台不提供自定义音色找回功能/);

    const taskInfo = (await findTaskInfo(designRecord))!;
    const childEntry = (await readTaskInfo(taskInfo)).records.find(entry => resolve(dirname(taskInfo), entry.path) === created.record);
    assert.equal(childEntry?.kind, 'aihub-job');
    await updateTaskInfo(taskInfo, info => { info.records = info.records.filter(entry => entry.path !== childEntry!.path); });
    await rm(String(details.previews[2]!.file));
    queried = { id: String(created.task_id), task_id: String(created.task_id), model: CREATE, status: 'SUCCESS', data: rawVoice };
    const restored = await createVoice(cfg, designRecord, undefined, 0);
    assert.equal(restored.voice_id, 'saved-custom-id');
    assert.equal(posts.length, 2);
    assert.equal(queries.length, 0, 'already-SUCCESS V3 Create recovers locally without unnecessary query');
    await assert.rejects(createVoice(cfg, designRecord, { ...selection(), generated_voice_id: 'candidate-A' }, 0), /another selection/);

    const missing = await generate(cfg, { media: 'audio', model: DESIGN, params: { voice_description: description, auto_generate_text: true }, outputDir: dir, waitSeconds: 0 });
    const missingJob = await readJob(String(missing.record));
    await rm(missingJob.files.find(f => f.url.endsWith('/C.wav'))!.path);
    await assert.rejects(createVoice(cfg, String(missing.record), selection(), 0));

    createStatus = 'FAILURE';
    const failedDesign = await generate(cfg, { media: 'audio', model: DESIGN, params: { voice_description: description, auto_generate_text: true }, outputDir: dir, waitSeconds: 0 });
    const failed = await createVoice(cfg, String(failedDesign.record), selection(), 0);
    assert.equal(failed.status, 'remote_failed');
    assert.equal(failed.voice_id, undefined);
    queried = { id: String(failed.task_id), task_id: String(failed.task_id), model: CREATE, status: 'FAILURE', error: { code: 'upstream_error', message: 'custom voice capacity 30/30' } };
    const before = posts.length;
    assert.equal((await createVoice(cfg, String(failedDesign.record), undefined, 0)).status, 'remote_failed');
    assert.equal(posts.length, before);

    const unknownDesign = await generate(cfg, { media: 'audio', model: DESIGN, params: { voice_description: description, auto_generate_text: true }, outputDir: dir, waitSeconds: 0 });
    createStatus = 'IN_PROGRESS';
    const pending = await createVoice(cfg, String(unknownDesign.record), selection(), 0);
    const statePath = String(pending.creation_record);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    delete state.task_record;
    delete state.result;
    await writePrivateRecord(statePath, state);
    const unknownPosts = posts.length;
    assert.equal((await createVoice(cfg, String(unknownDesign.record), undefined, 0)).status, 'submission_unknown');
    assert.equal(posts.length, unknownPosts);

    const malformedDesign = await generate(cfg, { media: 'audio', model: DESIGN, params: { voice_description: description, auto_generate_text: true }, outputDir: dir, waitSeconds: 0 });
    createStatus = 'SUCCESS';
    createHasId = false;
    const malformed = await createVoice(cfg, String(malformedDesign.record), selection(), 0);
    assert.equal(malformed.status, 'download_failed');
    assert.equal(malformed.voice_id, undefined);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('incomplete Design results cannot become synthesized voice IDs', () => {
  for (const data of [
    {},
    { text: '', previews: [] },
    { text: 'test', previews: [{ generated_voice_id: 'one', audio_url: 'data:audio/wav;base64,YQ==' }] },
    { text: 'test', previews: [{ generated_voice_id: 'one', audio_url: 'https://fixture.invalid/one' }, { generated_voice_id: 'one', audio_url: 'https://fixture.invalid/two' }] },
  ]) {
    assert.throws(() => voiceDesign({ id: 'design-1', task_id: 'design-1', status: 'SUCCESS', data }));
  }
});
