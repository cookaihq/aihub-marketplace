import test from 'node:test';
import assert from 'node:assert/strict';
import { AihubmaxClient } from '../src/apiClient.js';
import { describe, models, validateGeneration, generationModelAvailable } from '../src/models.js';

const imageModels = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'];

test('GPT Image 2.6 unlocks editing, mask, SVG and GIF on V3 alongside 2.5', async () => {
  for (const model of imageModels) {
    for (const quality of ['auto', 'low', 'medium', 'high']) {
      assert.equal((await validateGeneration('image', model, { prompt: 'A product photo', quality })).endpointPath, '/v3/task/submit');
    }
    for (const output_format of ['png', 'webp']) {
      await assert.doesNotReject(() => validateGeneration('image', model, {
        prompt: 'Replace the masked background',
        image_urls: ['https://example.test/product.png'],
        mask_url: 'https://example.test/mask.png',
        background: 'transparent',
        output_format,
        n: 2,
      }));
    }
    await assert.rejects(() => validateGeneration('image', model, { prompt: 'An icon', background: 'transparent', output_format: 'jpeg' }), /png|webp/);
  }
  for (const output_format of ['svg', 'gif']) {
    await assert.doesNotReject(() => validateGeneration('image', 'gpt-image-2.6-flare', { prompt: 'Vector badge', output_format }));
  }
});

test('Seedance 2.5 uses flat V3 IDs and rejects retired three-split /e/v1 IDs with migration guidance', async () => {
  assert.equal((await validateGeneration('video', 'seedance-2.5', { prompt: 'A moving circle', resolution: '720p', duration: 5 })).endpointPath, '/v3/task/submit');
  assert.equal((await validateGeneration('video', 'seedance-2.5-c', { prompt: 'Longer clip', resolution: '720p', duration: 15 })).endpointPath, '/v3/task/submit');
  assert.equal((await validateGeneration('video', 'seedance-2.5-f', { prompt: 'Portrait clip', image_urls: ['https://example.test/face.png'] })).endpointPath, '/v3/task/submit');
  for (const retired of ['seedance-2.5-text-to-video', 'seedance-2.5-image-to-video', 'seedance-2.5-reference-to-video']) {
    await assert.rejects(() => validateGeneration('video', retired, { prompt: 'Move' }), /8\.0\.0 退役.*seedance-2\.5/);
    await assert.rejects(() => describe(retired), /8\.0\.0 退役.*seedance-2\.5/);
  }
});

test('Route C 3-source intersection filters by /api/pricing, /v1/models and hiddenModels, and diagnoses missing groups', async () => {
  const ids = [
    'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare',
    'seedance-2.5', 'seedance-2.5-c', 'minimax-h3', 'sync-3', 'fabric-1.0[480p]', 'fabric-1.0[720p]',
    'suno/music', 'suno-v6', // suno-v6 is hidden!
  ];
  const client = new AihubmaxClient({ apiKey: 'offline-fixture', baseUrl: 'https://example.invalid' });
  client.listLiveModels = async () => new Map(ids.map(id => [id, { id }]));
  client.getPricing = async () => ({
    models: new Map([
      ...ids.map((id): [string, { model_name: string; enable_groups: string[] }] => [id, { model_name: id, enable_groups: ['auto', 'seedance-cheap1'] }]),
      ['magi-2', { model_name: 'magi-2', enable_groups: ['video-vip'] }],
    ]),
    groupRatio: { auto: 1, 'seedance-cheap1': 0.4, 'video-vip': 1 },
  });
  const output = await models(client);
  assert.equal(output.availability_known, true);
  const rows = output.models as Array<{ model: string; preferred: boolean; default: boolean; available_resolutions?: string[] }>;
  assert.ok(rows.some(r => r.model === 'gpt-image-2.6-flare' && r.default));
  assert.ok(rows.some(r => r.model === 'seedance-2.5' && r.default));
  assert.ok(rows.some(r => r.model === 'fabric-1.0' && r.available_resolutions?.includes('720p')));
  assert.equal(rows.some(r => r.model === 'suno-v6'), false, 'hiddenModels must never enter executable candidates');
  if ('unavailable_in_current_key' in output && Array.isArray(output.unavailable_in_current_key)) {
    const diag = output.unavailable_in_current_key.find(d => d.model === 'magi-2');
    assert.ok(diag, 'should diagnose models enabled in /api/pricing but absent from /v1/models');
    assert.deepEqual(diag.enable_groups, ['video-vip']);
    assert.match(String(diag.next_step), /aihub-setting/);
  } else {
    assert.fail('expected unavailable_in_current_key in live models output');
  }
});

test('digital-human schemas enforce sync-3 and fabric-1.0 boundaries on V3', async () => {
  const sync = { video_url: 'https://example.test/person.mp4', audio_url: 'https://example.test/voice.wav' };
  for (const sync_mode of ['bounce', 'loop', 'cut_off', 'silence', 'remap']) {
    assert.equal((await validateGeneration('video', 'sync-3', { ...sync, sync_mode })).endpointPath, '/v3/task/submit');
  }
  for (const params of [{ temperature: 0.5 }, { active_speaker: true }, { sync_mode: 'unknown' }, { prompt: 'talk' }]) {
    await assert.rejects(() => validateGeneration('video', 'sync-3', { ...sync, ...params }));
  }
  const avatar = { image_url: 'https://example.test/face.png', audio_url: sync.audio_url };
  for (const resolution of ['480p', '720p']) {
    await assert.doesNotReject(() => validateGeneration('video', 'fabric-1.0', { ...avatar, resolution }));
  }
  for (const params of [{ resolution: '1080p' }, { resolution: '720p', prompt: 'talk' }, { resolution: '720p', turbo_mode: true }]) {
    await assert.rejects(() => validateGeneration('video', 'fabric-1.0', { ...avatar, ...params }));
  }
  const desc = await describe('sync-3');
  assert.equal(desc.protocol, 'v3-async-task');
});

test('Fabric availability requires the requested resolution and never infers other model families', async () => {
  const live = new Map([['fabric-1.0[480p]', { id: 'fabric-1.0[480p]' }]]);
  assert.equal(generationModelAvailable(live, 'fabric-1.0', { resolution: '480p' }), true);
  assert.equal(generationModelAvailable(live, 'fabric-1.0', { resolution: '720p' }), false);
  assert.equal(generationModelAvailable(live, 'fabric-1.0', { resolution: '1080p' }), false);
  assert.equal(generationModelAvailable(live, 'fabric-1.0-fast', { resolution: '480p' }), false);
  const client = new AihubmaxClient({ apiKey: 'offline-fixture', baseUrl: 'https://example.invalid' });
  client.listLiveModels = async () => live;
  client.getPricing = async () => ({ models: new Map([['fabric-1.0[480p]', { model_name: 'fabric-1.0[480p]', enable_groups: ['auto'] }]]), groupRatio: { auto: 1 } });
  const output = await models(client, 'video');
  assert.deepEqual(
    output.models.map(row => ({ model: row.model, resolutions: 'available_resolutions' in row ? row.available_resolutions : undefined })),
    [{ model: 'fabric-1.0', resolutions: ['480p'] }],
  );
});

test('retired doc2x-v3 and suno-v6 give actionable notices via describe', async () => {
  await assert.rejects(() => describe('suno-v6'), /suno\/music/);
  await assert.rejects(() => describe('doc2x-v3'), /仅支持 PDF/);
});
