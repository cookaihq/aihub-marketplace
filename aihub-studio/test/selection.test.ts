import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig, type LoadedConfig } from '../src/config.js';
import { selectionPlan } from '../src/selection.js';

const cfg = (skill: string, models?: string[]): LoadedConfig => ({
  skill,
  apiKey: 'fixture',
  baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { policy: 'auto', models, sources: {} },
});

test('model lists use caller-specific layering, replace lower lists and disclose sources', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-selection-'));
  const home = join(dir, 'user');
  const project = join(dir, 'project');
  await mkdir(project);
  await mkdir(join(home, '.config', 'aihub-studio'), { recursive: true });
  const shared = join(home, '.config', 'aihub-studio', '.env');
  const image = join(project, '.env.aihub-studio');
  try {
    await writeFile(shared, 'AIHUB_API_KEY=fixture\nAIHUB_IMAGE_MODELS=a,b\nAIHUB_VIDEO_MODELS=c,d\nAIHUB_MODEL_FALLBACK_POLICY=confirm');
    await writeFile(image, 'AIHUB_IMAGE_MODELS=e,f\nAIHUB_MODEL_MAX_ATTEMPTS=2');
    const options = { cwd: project, homeDirectory: home, env: {} };
    const selected = loadConfig({ ...options, skill: 'aihub-image' });
    assert.deepEqual(selected.modelSelection?.models, ['e', 'f']);
    assert.equal(selected.modelSelection?.policy, 'confirm');
    assert.equal(selected.modelSelection?.maxAttempts, 2);
    assert.equal(selected.modelSelection?.sources.AIHUB_IMAGE_MODELS, image);
    assert.deepEqual(loadConfig({ ...options, skill: 'aihub-video' }).modelSelection?.models, ['c', 'd']);
    await writeFile(image, 'AIHUB_IMAGE_MODELS=" "');
    assert.deepEqual(loadConfig({ ...options, skill: 'aihub-image' }).modelSelection?.models, ['a', 'b']);
    assert.deepEqual(loadConfig({ ...options, skill: 'aihub-image', env: { AIHUB_IMAGE_MODELS: 'g' } }).modelSelection?.models, ['g']);
    const onlyKey = loadConfig({ ...options, skill: 'aihub-image', useGlobalConfig: false, env: { AIHUB_API_KEY: 'fixture' } });
    assert.equal(onlyKey.baseUrl, 'https://api.aihubmax.com');
    assert.equal(onlyKey.modelSelection?.policy, 'auto');
    assert.equal(onlyKey.modelSelection?.models, undefined);
    for (const env of [{ AIHUB_IMAGE_MODELS: 'a,a' }, { AIHUB_IMAGE_MODELS: 'a,,b' }, { AIHUB_MODEL_FALLBACK_POLICY: 'unknown' }, { AIHUB_MODEL_MAX_ATTEMPTS: '0' }, { AIHUB_MODEL_MAX_ATTEMPTS: '1.5' }]) {
      assert.throws(() => loadConfig({ ...options, skill: 'aihub-image', useGlobalConfig: false, env: { AIHUB_API_KEY: 'fixture', ...env } }));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('explicit user models are fixed, configured order wins, builtin defaults remain task-specific', async () => {
  const request = { operation: 'image-generate', original_request: 'A red cat', prompt: 'A red cat', image_priority: 'detail' };
  assert.equal((await selectionPlan(cfg('aihub-image'), request)).candidates[0]?.model, 'gpt-image-2.6-sunburst');
  const configured = cfg('aihub-image', ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']);
  assert.equal((await selectionPlan(configured, request)).candidates[0]?.model, 'gpt-image-2.5-flare');
  const fixed = await selectionPlan(configured, { ...request, model: 'gpt-image-2.5-sunburst' });
  assert.equal(fixed.policy, 'off');
  assert.equal(fixed.source, 'user');
  assert.equal(fixed.candidates.length, 1);
  assert.equal((await selectionPlan(cfg('aihub-image'), { ...request, image_priority: 'speed' })).candidates.length, 1);
});

test('flat V3 video defaults and audio task boundaries prevent cross-purpose fallback', async () => {
  const plan = await selectionPlan(cfg('aihub-video', ['seedance-2.5', 'sync-3']), {
    operation: 'video-start-frame',
    original_request: 'Animate this as the first frame',
    prompt: 'Move forward',
    inputs: { images: ['https://fixture.invalid/frame.png'] },
  });
  assert.deepEqual(plan.candidates.map(c => c.model), ['seedance-2.5']);
  assert.equal(plan.candidates[0]?.params?.image_url, 'https://fixture.invalid/frame.png');
  assert.equal(plan.excluded.length, 1);
  assert.ok(plan.candidates[0]?.cost_estimate?.is_estimate);

  const transcribe = await selectionPlan(cfg('aihub-audio', ['eleven_v4/text-to-speech', 'paraformer-v2']), {
    operation: 'audio-transcribe',
    original_request: 'Transcribe this recording',
    inputs: { audios: ['https://fixture.invalid/recording.mp3'] },
  });
  assert.deepEqual(transcribe.candidates.map(c => c.model), ['paraformer-v2']);
  assert.deepEqual(transcribe.candidates[0]?.params?.file_urls, ['https://fixture.invalid/recording.mp3']);
});

test('candidates preserve strict inputs and reject raw local image paths', async () => {
  const extra = await selectionPlan(cfg('aihub-video'), {
    operation: 'video-start-frame',
    original_request: 'Use both frames',
    prompt: 'Move',
    inputs: { images: ['https://fixture.invalid/1.png', 'https://fixture.invalid/2.png'] },
  });
  assert.match(extra.candidates[0]?.rejection ?? '', /exactly one/);
  await assert.rejects(
    () => selectionPlan(cfg('aihub-image'), {
      operation: 'image-edit',
      original_request: 'edit',
      prompt: 'edit',
      inputs: { images: ['/local/image.png'] },
    }),
    /remote HTTP/,
  );
  const music = await selectionPlan(cfg('aihub-music', ['lyria-3-pro-preview', 'suno/music']), {
    operation: 'music-description',
    original_request: 'music',
    prompt: 'music',
  });
  assert.deepEqual(music.candidates.map(c => c.model), ['lyria-3-pro-preview', 'suno/music']);
  assert.equal(music.candidates[0]?.protocol, 'gemini-native');
  assert.equal(music.candidates[1]?.protocol, 'v3-async-task');
});

test('digital-human defaults construct V3 model-specific requests and preserve explicit choices', async () => {
  const inputs = { videos: ['https://fixture.invalid/person.mp4'], audios: ['https://fixture.invalid/voice.wav'] };
  const sync = { operation: 'video-lipsync', original_request: 'Synchronize this video with this recording', inputs };
  const plan = await selectionPlan(cfg('aihub-video'), sync);
  assert.equal(plan.source, 'built-in');
  assert.equal(plan.candidates[0]?.model, 'sync-3');
  assert.equal(plan.candidates[0]?.protocol, 'v3-async-task');
  assert.deepEqual(plan.candidates[0]?.params, { video_url: inputs.videos[0], audio_url: inputs.audios[0] });

  for (const requirements of [{ temperature: 0.8 }, { active_speaker: true }]) {
    const rejected = (await selectionPlan(cfg('aihub-video'), { ...sync, requirements })).candidates[0]!;
    assert.ok(rejected.rejection);
    assert.equal(rejected.params, undefined);
  }
  const legacy = await selectionPlan(cfg('aihub-video', ['lipsync-2']), { ...sync, requirements: { temperature: 0.8, active_speaker: true } });
  assert.equal(legacy.source, 'configuration');
  assert.equal(legacy.candidates[0]?.params?.temperature, 0.8);

  const avatar = {
    operation: 'video-avatar',
    original_request: 'Make this portrait speak the recording',
    inputs: { images: ['https://fixture.invalid/portrait.png'], audios: inputs.audios },
  };
  const defaultAvatar = (await selectionPlan(cfg('aihub-video'), avatar)).candidates[0]!;
  assert.equal(defaultAvatar.model, 'fabric-1.0');
  assert.deepEqual(defaultAvatar.params, { image_url: avatar.inputs.images[0], audio_url: inputs.audios[0], resolution: '720p' });
  assert.equal((await selectionPlan(cfg('aihub-video'), { ...avatar, requirements: { resolution: '480p' } })).candidates[0]?.params?.resolution, '480p');
  for (const extra of [{ prompt: 'Turn left' }, { requirements: { resolution: '1080p' } }]) {
    assert.ok((await selectionPlan(cfg('aihub-video'), { ...avatar, ...extra })).candidates[0]?.rejection);
  }
});

test('understanding operation is cleanly rejected as retired in Studio 8.0.0', async () => {
  await assert.rejects(
    () => selectionPlan(cfg('aihub-image'), {
      operation: 'understanding',
      original_request: 'Describe this image',
      prompt: 'Describe',
      inputs: { images: ['https://fixture.invalid/img.png'] },
    }),
    /8\.0\.0.*移除|retired in aihub-studio 8\.0\.0|Unsupported operation/,
  );
});
