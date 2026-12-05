import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { AihubmaxClient, type PricingEntry, type PricingTable } from '../src/apiClient.js';
import { findIndexModel, loadBundledFallbackIndex } from '../src/catalog.js';
import { loadAccountConfig, type LoadedConfig } from '../src/config.js';
import { extractProducedEntities } from '../src/entities.js';
import {
  canAttemptModelExecution,
  diagnoseUnavailableModel,
  inferKeyGroupVisibility,
  isOmittedFromV1ModelsByPluginBilling,
  models,
} from '../src/models.js';
import { estimateModelCost } from '../src/pricing.js';
import { selectionPlan } from '../src/selection.js';
import { keyListCommand } from '../src/settingCommands.js';
import { extractV3MediaUrls } from '../src/workflow.js';

const imageCfg: LoadedConfig = {
  skill: 'aihub-image',
  apiKey: 'fixture-key',
  baseUrl: 'https://fixture.invalid',
  sources: { AIHUB_API_KEY: 'fixture' },
  modelSelection: { policy: 'auto', sources: {} },
};

const videoCfg: LoadedConfig = { ...imageCfg, skill: 'aihub-video' };
const musicCfg: LoadedConfig = { ...imageCfg, skill: 'aihub-music' };

test('v2026-12-04.7 bundled fallback index carries new models and pricingRules', () => {
  const index = loadBundledFallbackIndex();
  assert.equal(index.version, '2026-12-04.7');
  assert.ok(index.models.length >= 131);
  for (const id of [
    'omnihuman-2.0',
    'lyria-3.5',
    'seedream-5.5',
    'seedream-5.5/layerize',
    'kling-4.0/text-to-video',
    'kling-4.0-flash/omni-video',
    'wan3.0-video',
    'gemini-omni-1.2-flash',
    'flux-3-video',
    'grok-imagine-image-2.0',
    'mai-image-2.7-flash',
  ]) {
    assert.ok(findIndexModel(index, id), `missing bundled model ${id}`);
  }
});

test('selectionPlan handles omnihuman-2.0, lyria-3.5, image-utility, midjourney/describe and kling-4.0 videos', async () => {
  const omniPlan = await selectionPlan(videoCfg, {
    operation: 'video-avatar',
    original_request: 'Speak with portrait',
    prompt: 'Natural warm smile',
    model: 'omnihuman-2.0',
    inputs: { images: ['https://files.example.invalid/p.png'], audios: ['https://files.example.invalid/v.mp3'] },
  });
  assert.equal(omniPlan.candidates[0]?.rejection, undefined);
  assert.equal(omniPlan.candidates[0]?.params?.resolution, undefined);
  assert.equal(omniPlan.candidates[0]?.params?.prompt, 'Natural warm smile');

  const lyriaDesc = await selectionPlan(musicCfg, {
    operation: 'music-description',
    original_request: 'Lo-fi rain beat',
    prompt: 'Gentle lo-fi chillhop beat with rain',
    model: 'lyria-3.5',
  });
  assert.equal(lyriaDesc.candidates[0]?.rejection, undefined);

  const lyriaLyrics = await selectionPlan(musicCfg, {
    operation: 'music-lyrics',
    original_request: 'Sing my lyrics',
    prompt: '[Verse]\nHello',
    model: 'lyria-3.5',
  });
  assert.match(lyriaLyrics.candidates[0]?.rejection ?? '', /lyria-3\.5/);

  const layerPlan = await selectionPlan(imageCfg, {
    operation: 'image-utility',
    original_request: 'Split layers',
    model: 'seedream-5.5/layerize',
    inputs: { images: ['https://files.example.invalid/art.png'] },
  });
  assert.equal(layerPlan.candidates[0]?.rejection, undefined);
  assert.equal(layerPlan.candidates[0]?.params?.image_url, 'https://files.example.invalid/art.png');
  assert.equal(layerPlan.candidates[0]?.params?.image_urls, undefined);

  const mjDescribePlan = await selectionPlan(imageCfg, {
    operation: 'image-utility',
    original_request: 'Describe this image',
    model: 'midjourney/describe',
    inputs: { images: ['https://files.example.invalid/mj.png'] },
  });
  assert.equal(mjDescribePlan.candidates[0]?.rejection, undefined);
  assert.equal(mjDescribePlan.candidates[0]?.params?.image, 'https://files.example.invalid/mj.png');

  const klingVideoPlan = await selectionPlan(videoCfg, {
    operation: 'video-start-frame',
    original_request: 'Animate portrait cleanly',
    prompt: 'Camera pushes slowly forward',
    model: 'kling-4.0/image-to-video',
    inputs: { images: ['https://files.example.invalid/start.png'] },
    requirements: { resolution: '1080p', duration: 6, dynamic_range: 'hdr' },
  });
  assert.equal(klingVideoPlan.candidates[0]?.rejection, undefined);
  assert.deepEqual(klingVideoPlan.candidates[0]?.params?.settings, { resolution: '1080p', duration: 6, dynamic_range: 'hdr' });
  assert.equal(klingVideoPlan.candidates[0]?.params?.prompt, undefined);
  assert.deepEqual(klingVideoPlan.candidates[0]?.params?.contents, [
    { type: 'prompt', text: 'Camera pushes slowly forward' },
    { type: 'first_frame', url: 'https://files.example.invalid/start.png' },
  ]);
});

test('extractV3MediaUrls extracts data.layers[] and entities extracts draft_cache and interaction_id', () => {
  const index = loadBundledFallbackIndex();
  const urls = extractV3MediaUrls({
    layers: [
      { url: 'https://files.example.invalid/layer1.png' },
      { image_url: 'https://files.example.invalid/layer2.png' },
    ],
  }, 'image', 'seedream-5.5/layerize');
  assert.deepEqual(urls, [
    'https://files.example.invalid/layer1.png',
    'https://files.example.invalid/layer2.png',
  ]);

  const flux = findIndexModel(index, 'flux-3-video')!;
  const omni = findIndexModel(index, 'gemini-omni-1.2-flash')!;
  assert.deepEqual(extractProducedEntities(flux.workflow, { draft_cache: 'dc_abc123' }).byType.draft_cache, ['dc_abc123']);
  assert.deepEqual(extractProducedEntities(omni.workflow, { interaction_id: 'int_xyz789' }).byType.interaction_id, ['int_xyz789']);
});

test('pricing engine handles Seedream variants/surcharges, Flux tierSuffix, Grok medium, and Kling timed per_credit HDR', async () => {
  const index = loadBundledFallbackIndex();
  const pricingTable: PricingTable = {
    groupRatio: { bytedance: 1, 'seedream-cheap': 1, 'black-forest-labs': 1, 'flux-official-cheap': 0.7, xai: 1, 'xai-cheap': 0.8, kling: 1 },
    models: new Map([
      ['seedream-5.5', {
        model_name: 'seedream-5.5',
        enable_groups: ['bytedance', 'seedream-cheap'],
        billing_plugin_variants: [
          {
            plugin_key: 'aihub-seedream-fal',
            billing_mode: 'tiered_expr',
            billing_expr: 'u("resolution") == "1k" ? tier("1k", u("count") * (0.03 + u("input_images") * 0.012)) : (u("resolution") == "2k" ? tier("2k", u("count") * (0.0525 + u("input_images") * 0.012)) : tier("4k", u("count") * (0.1185 + u("input_images") * 0.012)))',
          },
          {
            plugin_key: 'aihub-seedream-hongniao',
            billing_mode: 'tiered_expr',
            billing_expr: 'tier("standard", u("calls") * 0.028)',
          },
        ],
      }],
      ['seedream-5.5/layerize', {
        model_name: 'seedream-5.5/layerize',
        enable_groups: ['bytedance'],
        billing_plugin_variants: [
          { plugin_key: 'aihub-seedream-fal', billing_mode: 'tiered_expr', billing_expr: 'u("resolution") == "1k" ? tier("1k", 0.012 + u("count") * 0.03) : tier("2k", 0.012 + u("count") * 0.0405)' },
        ],
      }],
      ['flux-3-video', {
        model_name: 'flux-3-video',
        enable_groups: ['black-forest-labs', 'flux-official-cheap'],
        billing_plugin_variants: [
          { plugin_key: 'aihub-flux-fal', billing_mode: 'tiered_expr', billing_expr: 'u("mode") == "draft" ? tier("draft", u("duration") * 0.06) : (u("mode") == "extend" ? tier("extend_720p", u("duration") * 0.41) : tier("720p", u("duration") * 0.17))' },
        ],
      }],
      ['grok-imagine-image-2.0', {
        model_name: 'grok-imagine-image-2.0',
        enable_groups: ['xai', 'xai-cheap'],
        billing_plugin_variants: [
          { plugin_key: 'aihub-grok-image-fal', billing_mode: 'tiered_expr', billing_expr: 'u("quality") == "medium" ? tier("1k_medium", u("count") * 0.06 + u("input_images") * 0.01) : tier("1k_low", u("count") * 0.04 + u("input_images") * 0.01)' },
        ],
      }],
      ['kling-4.0/text-to-video', { model_name: 'kling-4.0/text-to-video', enable_groups: ['kling'] }],
      ['kling-4.0/omni-video', { model_name: 'kling-4.0/omni-video', enable_groups: ['kling'] }],
    ]),
  };

  // Seedream 5.5 2K single PNG hits seedream-cheap $0.028 min and bytedance $0.0525 std
  const seedream2k = await estimateModelCost(findIndexModel(index, 'seedream-5.5')!, {
    params: { resolution: '2k' },
    pricingTable,
  });
  assert.equal(seedream2k.min_group_estimate?.group, 'seedream-cheap');
  assert.equal(seedream2k.min_group_estimate?.estimated_cost_usd, 0.028);
  assert.equal(seedream2k.standard_group_estimate?.group, 'bytedance');
  assert.equal(seedream2k.standard_group_estimate?.estimated_cost_usd, 0.0525);

  // Seedream 5.5 1K edit (2 images, num_images=2) falls back from seedream-cheap to bytedance: 2*(0.03 + 2*0.012)=0.108
  const seedream1kEdit = await estimateModelCost(findIndexModel(index, 'seedream-5.5')!, {
    params: { resolution: '1k', num_images: 2, image_urls: ['https://a/1.png', 'https://a/2.png'] },
    pricingTable,
  });
  assert.equal(seedream1kEdit.min_group_estimate?.group, 'bytedance');
  assert.equal(seedream1kEdit.base_cost_usd, 0.108);

  // Seedream layerize 2k singular image_url surcharge: 0.0405 + 0.012 = 0.0525
  const layerEst = await estimateModelCost(findIndexModel(index, 'seedream-5.5/layerize')!, {
    params: { resolution: '2k', image_url: 'https://a/art.png' },
    pricingTable,
  });
  assert.equal(layerEst.base_cost_usd, 0.0525);

  // Flux 3 video draft ($0.06/s * 5s = $0.30 base -> 0.7x = $0.21) & extend ($0.41/s * 5s = $2.05)
  const fluxDraft = await estimateModelCost(findIndexModel(index, 'flux-3-video')!, {
    params: { draft: true, duration: 5, resolution: '720p' },
    pricingTable,
  });
  assert.equal(fluxDraft.base_cost_usd, 0.3);
  assert.equal(fluxDraft.estimated_cost_usd, 0.21);

  const fluxExtend = await estimateModelCost(findIndexModel(index, 'flux-3-video')!, {
    params: { video_url: 'https://a/v.mp4', duration: 5, resolution: '720p' },
    pricingTable,
  });
  assert.equal(fluxExtend.base_cost_usd, 2.05);

  // Grok 1K medium + 1 ref image: 0.06 + 0.01 = $0.07 base -> 0.8x = $0.056
  const grokMed = await estimateModelCost(findIndexModel(index, 'grok-imagine-image-2.0')!, {
    params: { resolution: '1k', quality: 'medium', image_urls: ['https://a/r.png'] },
    pricingTable,
  });
  assert.equal(grokMed.base_cost_usd, 0.07);
  assert.equal(grokMed.estimated_cost_usd, 0.056);

  // Kling 4.0 T2V 1080p HDR 5s: (1.5 + 0.3) * 5 * 0.157 = 9 * 0.157 = $1.413
  const klingHdr = await estimateModelCost(findIndexModel(index, 'kling-4.0/text-to-video')!, {
    params: { settings: { resolution: '1080p', duration: 5, dynamic_range: 'hdr' } },
    pricingTable,
  });
  assert.equal(klingHdr.base_cost_usd, 1.413);

  // Kling 4.0 Omni video with feature_video content 720p SDR 5s: (1.0 * 0.6) * 5 * 0.157 = 3 * 0.157 = $0.471
  const klingOmni = await estimateModelCost(findIndexModel(index, 'kling-4.0/omni-video')!, {
    params: { settings: { resolution: '720p', duration: 5 }, contents: [{ type: 'feature_video', url: 'https://a/v.mp4' }] },
    pricingTable,
  });
  assert.equal(klingOmni.base_cost_usd, 0.471);
});

test('gpt-realtime-2.1 is excluded from audio discovery and removed legacy groups trigger 403 migration warning', async () => {
  const index = loadBundledFallbackIndex();
  const server = createServer((req, res) => {
    if (req.url === '/pricing/data/index.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(index));
      return;
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'gpt-realtime-2.1' }] }));
      return;
    }
    if (req.url === '/api/pricing') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        data: [{ model_name: 'gpt-realtime-2.1', enable_groups: ['default'] }],
        group_ratio: { default: 0.3 },
      }));
      return;
    }
    if (req.url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: { quota_per_unit: 500000 } }));
      return;
    }
    if (req.url === '/api/user/self/groups') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: { auto: 'Auto', image: 'Old Image', bytedance: 'ByteDance' } }));
      return;
    }
    if (req.url === '/api/token/auto-groups') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: { max_count: 5 } }));
      return;
    }
    if (req.url === '/api/token/?p=0&size=100') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        data: {
          items: [{ id: 9, name: 'old_img_key', group: 'image', status: 1, remain_quota: 500000, unlimited_quota: false, expired_time: -1, cross_group_retry: false }],
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cacheDir = await mkdtemp(join(tmpdir(), 'aihub-v810-cache-'));
  try {
    const client = new AihubmaxClient({ baseUrl: base, apiKey: 'fixture' });
    const discovered = await models(client, 'audio', undefined, { online: true, cacheDir });
    assert.ok(!(discovered.models as Array<{ model: string }>).some(m => m.model === 'gpt-realtime-2.1'));

    const diag = diagnoseUnavailableModel('seedream-5.5', { model_name: 'seedream-5.5', enable_groups: ['image', 'bytedance'] }, new Map());
    assert.deepEqual(diag?.removed_groups_involved, ['image']);
    assert.match(diag?.reason ?? '', /403/);

    const acctCfg = {
      ...loadAccountConfig({ skill: 'aihub-setting', cwd: process.cwd(), homeDirectory: process.cwd(), env: { AIHUB_ACCESS_TOKEN: 'pat-fixture-1234' }, useGlobalConfig: false }),
      baseUrl: base,
    };
    const listed = await keyListCommand(acctCfg);
    assert.equal(listed.removed_group_keys_count, 1);
    assert.match(String(listed.removed_warning), /已下线旧分组/);
    assert.ok(!(listed.available_groups as string[]).includes('image'));
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('billing_plugin_variants V3 omission: infers full Auto vs restricted Key visibility and execution eligibility', async () => {
  const canaries = [
    ['canary-suno', 'suno'],
    ['canary-eleven', 'elevenlabs'],
    ['canary-mj', 'midjourney'],
    ['canary-kling', 'kling'],
    ['canary-ali', 'alibaba'],
    ['canary-lipsync', 'lipsync'],
  ] as const;

  const pluginBilled = (id: string, enable_groups: string[]): [string, PricingEntry] => [id, {
    model_name: id,
    quota_type: 0,
    model_ratio: 37.5,
    model_price: 0,
    enable_groups,
    billing_plugin_variants: [{ plugin_key: `aihub-${id}`, billing_mode: 'tiered_expr', billing_expr: 'fixed(0.05)' }],
  }];

  const pricingTable: PricingTable = {
    models: new Map<string, PricingEntry>([
      ...canaries.map(([id, g]): [string, PricingEntry] => [id, { model_name: id, quota_type: 1, model_price: 0, enable_groups: [g] }]),
      pluginBilled('seedream-5.5', ['bytedance', 'seedream-cheap']),
      pluginBilled('flux-3-video', ['black-forest-labs', 'flux-official-cheap']),
      pluginBilled('lyria-3.5', ['google']),
      pluginBilled('kling-4.0/text-to-video', ['kling']),
    ]),
    groupRatio: {
      suno: 1, elevenlabs: 1, midjourney: 1, kling: 1, alibaba: 1, lipsync: 1,
      bytedance: 1, 'seedream-cheap': 1, 'black-forest-labs': 1, 'flux-official-cheap': 0.7, google: 1,
    },
  };

  assert.equal(isOmittedFromV1ModelsByPluginBilling(pricingTable.models.get('seedream-5.5')), true);
  assert.equal(isOmittedFromV1ModelsByPluginBilling(pricingTable.models.get('canary-kling')), false);

  // (a) Full Auto Key: >= 6 single-group canary hits unlock plugin-billed models in discovery & execution
  const autoLive = new Map(canaries.map(([id]) => [id, { id }] as const));
  const autoVis = inferKeyGroupVisibility(autoLive, pricingTable);
  assert.equal(autoVis.isFullAuto, true);
  assert.equal(autoVis.activeGroups.has('bytedance'), true);
  assert.equal(autoVis.activeGroups.has('google'), true);
  assert.equal(canAttemptModelExecution(autoLive, pricingTable, 'seedream-5.5'), true);
  assert.equal(canAttemptModelExecution(autoLive, pricingTable, 'flux-3-video'), true);
  assert.equal(canAttemptModelExecution(autoLive, pricingTable, 'lyria-3.5'), true);

  const clientAuto = new AihubmaxClient({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture' });
  clientAuto.listLiveModels = async () => autoLive;
  clientAuto.getPricing = async () => pricingTable;
  const discoveredAuto = await models(clientAuto, undefined, undefined, { online: false });
  const autoIds = (discoveredAuto.models as Array<{ model: string }>).map(r => r.model);
  assert.ok(autoIds.includes('seedream-5.5'));
  assert.ok(autoIds.includes('flux-3-video'));
  assert.ok(autoIds.includes('lyria-3.5'));
  assert.ok(autoIds.includes('kling-4.0/text-to-video'));

  // (b) Restricted Key: < 6 canary hits and kling canary absent -> seedream-5.5 in unavailable_in_current_key, kling-4.0 blocked
  const restrictedLive = new Map([['canary-ali', { id: 'canary-ali' }], ['canary-mj', { id: 'canary-mj' }]]);
  const restrictedVis = inferKeyGroupVisibility(restrictedLive, pricingTable);
  assert.equal(restrictedVis.isFullAuto, false);
  assert.equal(restrictedVis.groupsWithCanaries.has('kling'), true);
  assert.equal(canAttemptModelExecution(restrictedLive, pricingTable, 'kling-4.0/text-to-video'), false);

  const clientRestricted = new AihubmaxClient({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture' });
  clientRestricted.listLiveModels = async () => restrictedLive;
  clientRestricted.getPricing = async () => pricingTable;
  const discoveredRestricted = await models(clientRestricted, 'image', 'seedream-5.5', { online: false });
  assert.equal((discoveredRestricted.models as unknown[]).length, 0);
  const unavail = ('unavailable_in_current_key' in discoveredRestricted && Array.isArray(discoveredRestricted.unavailable_in_current_key))
    ? (discoveredRestricted.unavailable_in_current_key as Array<{ model: string }>)
    : [];
  assert.ok(unavail.some(u => u.model === 'seedream-5.5'));
});
