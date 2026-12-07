import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { AihubmaxClient } from '../src/apiClient.js';
import {
  findIndexModel,
  loadBundledFallbackIndex,
  loadModelApiSpec,
  loadModelDetailDoc,
  loadPricingIndex,
  resolveCatalogBaseUrl,
  type IndexModelEntry,
} from '../src/catalog.js';
import { AIHUB_CATALOG_BASE_URL, AIHUB_SERVICE_URL, type LoadedConfig } from '../src/config.js';
import { describe, modelDetailUrl } from '../src/models.js';
import { estimateModelCost } from '../src/pricing.js';
import {
  extractProducedEntities,
  filterModelsForRole,
  readEntitiesFromRecord,
  resolveRequiredEntity,
} from '../src/entities.js';
import { selectionPlan } from '../src/selection.js';
import { generate } from '../src/workflow.js';
import { downloadAssets } from '../src/download.js';
import { programChecks } from '../src/deliveryCheck.js';
import { writeJob } from '../src/state.js';
import type { RunRecord } from '../src/runs.js';

test('Route C disk cache supports live ETag 304, fresh_cache, stale_cache and bundled_fallback', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'aihub-route-c-cache-'));
  const bundled = loadBundledFallbackIndex();
  const sampleIndex = { ...bundled, version: 'test-live-v1' };
  let hits = 0;
  let mode: '200' | '304' | 'fail' = '200';
  const server = createServer((req, res) => {
    hits++;
    if (mode === 'fail') { res.writeHead(503).end('down'); return; }
    if (req.url === '/models/data/index.json') {
      if (mode === '304' && req.headers['if-none-match'] === '"etag-v1"') {
        res.writeHead(304, { ETag: '"etag-v1"' }).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"etag-v1"' }).end(JSON.stringify(sampleIndex));
      return;
    }
    if (req.url?.startsWith('/models/data/models/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        id: 'suno/music',
        upstreams: [{ protocol: 'v3-async-task', endpoint: '/v3/task/submit', params: [] }],
      }));
      return;
    }
    if (req.url?.startsWith('/models/data/docs/')) {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }).end('## Suno Music\n\nLive detail doc.\n');
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new AihubmaxClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'fixture' });
  try {
    // 1. Live fetch populates cache
    const live = await loadPricingIndex({ client, online: true, cacheDir });
    assert.equal(live.source, 'live');
    assert.equal(live.index.version, 'test-live-v1');
    assert.equal(hits, 1);

    // 2. Fresh cache hit without hitting network
    const fresh = await loadPricingIndex({ client, online: true, cacheDir });
    assert.equal(fresh.source, 'fresh_cache');
    assert.equal(hits, 1);

    // 3. Forced refresh sends If-None-Match and accepts 304
    mode = '304';
    const revalidated = await loadPricingIndex({ client, online: true, refresh: true, cacheDir });
    assert.equal(revalidated.source, 'live');
    assert.equal(hits, 2);

    // 4. Lazy apiSpec fetch caches by index.version + model id
    const suno = findIndexModel(live.index, 'suno/music')!;
    const spec1 = await loadModelApiSpec(suno, live.index.version, { client, online: true, cacheDir });
    assert.equal(spec1.spec?.upstreams?.[0]?.protocol, 'v3-async-task');
    assert.equal(hits, 3);
    const spec2 = await loadModelApiSpec(suno, live.index.version, { client, online: true, cacheDir });
    assert.equal(spec2.spec?.id, 'suno/music');
    assert.equal(hits, 3, 'cached apiSpec must not re-fetch');

    // 4b. Lazy detailDoc fetch + catalog base URL convergence assertions
    const doc1 = await loadModelDetailDoc(suno, live.index.version, { client, online: true, cacheDir });
    assert.equal(doc1.source, 'live');
    assert.match(doc1.doc ?? '', /Live detail doc/);
    assert.equal(hits, 4);
    assert.equal(resolveCatalogBaseUrl({ client: new AihubmaxClient({ baseUrl: AIHUB_SERVICE_URL, apiKey: 'k' }) }), AIHUB_CATALOG_BASE_URL);
    assert.equal(resolveCatalogBaseUrl({ catalogBaseUrl: 'https://custom.example/models/' }), 'https://custom.example/models');
    assert.equal(modelDetailUrl('suno/music'), 'https://aihubmax.com/models/suno/music');
    const describedSuno = await describe('suno/music', { online: false, cacheDir });
    assert.equal(describedSuno.detail_doc_url, 'https://aihubmax.com/models/suno/music');
    await assert.rejects(() => describe('doc2x-v3', { online: false, cacheDir }), /https:\/\/aihubmax\.com\/models\/doc2x-v3/);
    const serializedFallback = JSON.stringify(bundled);
    assert.equal(serializedFallback.includes('docs.aihubmax.com'), false, 'bundled fallback must not contain retired docs.aihubmax.com');
    assert.equal(serializedFallback.includes('api.aihubmax.com/pricing'), false, 'bundled fallback must not contain retired api.aihubmax.com/pricing');

    // 5. Stale cache fallback when TTL expired (>15 min) and network returns 503
    mode = 'fail';
    const stale = await loadPricingIndex({ client, online: true, cacheDir, now: Date.now() + 20 * 60 * 1000 });
    assert.equal(stale.source, 'stale_cache');
    assert.equal(stale.index.version, 'test-live-v1');

    // 6. Bundled fallback when cache directory is empty and network fails
    const emptyCache = await mkdtemp(join(tmpdir(), 'aihub-route-c-empty-'));
    try {
      const fallback = await loadPricingIndex({ client, online: true, cacheDir: emptyCache });
      assert.equal(fallback.source, 'bundled_fallback');
      assert.ok(fallback.index.models.length >= 100);
    } finally {
      await rm(emptyCache, { recursive: true, force: true });
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('pricing engine handles all 7 pricingRules modes, Seedance _ref_video vs MiniMax H3 duration sum, -c inflection and Auto ratios', async () => {
  const index = loadBundledFallbackIndex();
  const pricingTable = {
    models: new Map([
      ['seedance-2.5', {
        model_name: 'seedance-2.5',
        enable_groups: ['default', 'seedance-cheap1', 'seedance'],
        billing_expr: '720p=$0.2311/s, 720p_ref_video=$0.9676/s, 1080p=$0.45/s',
      }],
      ['seedance-2.5-c', {
        model_name: 'seedance-2.5-c',
        enable_groups: ['seedance-cheap1', 'seedance'],
        model_price: 2.5,
      }],
      ['minimax-h3', {
        model_name: 'minimax-h3',
        enable_groups: ['auto', 'cheap'],
      }],
      ['minimax-h3-c', {
        model_name: 'minimax-h3-c',
        enable_groups: ['auto', 'cheap'],
      }],
      ['suno/music', {
        model_name: 'suno/music',
        enable_groups: ['auto'],
      }],
    ]),
    groupRatio: { default: 1, 'seedance-cheap1': 0.4, seedance: 1, auto: 1, cheap: 0.5 },
  };

  // 1a. Seedance 2.5 standard 5s vs reference video tier_override (_ref_video)
  const seedance = findIndexModel(index, 'seedance-2.5')!;
  const std5s = await estimateModelCost(seedance, {
    params: { resolution: '720p', duration: 5 },
    pricingTable,
    index,
  });
  assert.equal(std5s.mode, 'per_second');
  assert.equal(std5s.is_estimate, true);
  assert.ok(std5s.base_cost_usd !== null && Math.abs(std5s.base_cost_usd - 5 * 0.2311) < 0.001);
  // Group ratio excludes deprecated 'default' and projects min (0.4x) vs standard (1.0x)
  assert.equal(std5s.min_group_estimate?.group, 'seedance-cheap1');
  assert.equal(std5s.standard_group_estimate?.group, 'seedance');
  assert.ok(std5s.auto_group_note?.includes('自动切换'));
  // Comparison with seedance-2.5-c: 5s ($1.1555) is cheaper than per-call ($2.5), while 20s ($4.622) makes -c cheaper!
  assert.equal(std5s.comparison?.counterpart_model, 'seedance-2.5-c');
  assert.equal(std5s.comparison?.cheaper_model, 'seedance-2.5');

  const long20s = await estimateModelCost(seedance, {
    params: { resolution: '720p', duration: 20 },
    pricingTable,
    index,
  });
  assert.equal(long20s.comparison?.cheaper_model, 'seedance-2.5-c');

  const refVideo5s = await estimateModelCost(seedance, {
    params: { resolution: '720p', duration: 5, video_urls: ['https://example.invalid/ref.mp4'] },
    pricingTable,
    index,
  });
  assert.ok(refVideo5s.base_cost_usd !== null && Math.abs(refVideo5s.base_cost_usd - 5 * 0.9676) < 0.001, `expected _ref_video rate, got ${refVideo5s.base_cost_usd}`);

  // 1b. MiniMax H3: output_plus_reference_video adds reference video duration; remote unknown warns
  const minimax = findIndexModel(index, 'minimax-h3')!;
  const mmNoRef = await estimateModelCost(minimax, { params: { resolution: '768p', duration: 6 }, pricingTable, index });
  const mmWithRef = await estimateModelCost(minimax, {
    params: { resolution: '768p', duration: 6, video_urls: ['https://example.invalid/ref.mp4'] },
    referenceVideoDurations: [4],
    pricingTable,
    index,
  });
  assert.equal(mmWithRef.mode, 'per_second');
  assert.ok(mmNoRef.base_cost_usd! > 0);
  assert.ok(Math.abs(mmWithRef.base_cost_usd! / mmNoRef.base_cost_usd! - 10 / 6) < 0.01, 'MiniMax H3 must bill output + reference video seconds');

  const mmUnknownRef = await estimateModelCost(minimax, {
    params: { resolution: '768p', duration: 6, video_urls: ['https://example.invalid/remote-ref.mp4'] },
    pricingTable,
    index,
  });
  assert.ok(mmUnknownRef.warnings.some(w => w.includes('未计入参考视频未知时长')));

  // 1c. per_second input (explicit input-billed pricingRules + scribe_v3/speech-to-text referencePricing)
  const scribe = findIndexModel(index, 'scribe_v3/speech-to-text')!;
  const scribeInputRule: IndexModelEntry = { ...scribe, pricingRules: { mode: 'per_second', billedDurationSource: 'input' } };
  const scribeCost = await estimateModelCost(scribeInputRule, { inputDurationSeconds: 120, pricingTable, index });
  assert.equal(scribeCost.mode, 'per_second');
  assert.ok(scribeCost.base_cost_usd !== null && Math.abs(scribeCost.base_cost_usd - 120 * 0.00005556) < 0.0001);
  const scribeFallback = await estimateModelCost(scribe, { inputDurationSeconds: 120, pricingTable, index });
  assert.ok(scribeFallback.base_cost_usd !== null && scribeFallback.base_cost_usd > 0);

  // 2. per_call with max_mode x2 multiplier + 2-track prorating (suno/music)
  const suno = findIndexModel(index, 'suno/music')!;
  const sunoStd = await estimateModelCost(suno, { params: { mv: 'chirp-v6' }, pricingTable, index });
  const sunoMax = await estimateModelCost(suno, { params: { mv: 'chirp-v6', max_mode: true }, pricingTable, index });
  assert.equal(sunoStd.mode, 'per_call');
  assert.equal(sunoStd.output_count_per_call, 2);
  assert.equal(sunoStd.partial_success_prorated, true);
  assert.ok(Math.abs(sunoMax.base_cost_usd! - sunoStd.base_cost_usd! * 2) < 0.0001);

  // 3. per_credit (kling-4.0 or midjourney)
  const creditModel = index.models.find(m => m.pricingRules?.mode === 'per_credit')!;
  assert.ok(creditModel, 'expected at least one per_credit model in fallback index');
  const credit1 = await estimateModelCost(creditModel, { params: { n: 1 }, index });
  const credit3 = await estimateModelCost(creditModel, { params: { n: 3 }, index });
  assert.equal(credit1.mode, 'per_credit');
  assert.ok(credit1.base_cost_usd !== null && credit1.base_cost_usd > 0);
  if (creditModel.pricingRules?.perOutputImage) {
    assert.ok(Math.abs(credit3.base_cost_usd! - credit1.base_cost_usd! * 3) < 0.0001);
  }

  // 4. per_character (eleven_v4/text-to-speech with Unicode code points)
  const tts = findIndexModel(index, 'eleven_v4/text-to-speech')!;
  const ttsCost = await estimateModelCost(tts, { params: { text: '你好👋'.repeat(100) }, index });
  assert.equal(ttsCost.mode, 'per_character');
  assert.ok(ttsCost.base_cost_usd !== null && ttsCost.base_cost_usd > 0);

  // 5, 6, 7: per_token, per_page, free
  const syntheticToken: IndexModelEntry = {
    id: 'synthetic-token', category: 'image', protocol: 'v3-async-task',
    pricingRules: { mode: 'per_token' },
    referencePricing: [{ name: 'default', input_token_price: 2, image_output_token_price: 60 }],
  };
  const tokenEst = await estimateModelCost(syntheticToken, { params: { prompt: 'hello world' } });
  assert.equal(tokenEst.mode, 'per_token');
  assert.ok(tokenEst.base_cost_usd !== null && tokenEst.base_cost_usd > 0);

  const syntheticPage: IndexModelEntry = {
    id: 'synthetic-page', category: 'tool', protocol: 'v3-async-task',
    pricingRules: { mode: 'per_page' },
    referencePricing: [{ name: 'default', unit_price: 0.005 }],
  };
  const pageEst = await estimateModelCost(syntheticPage, { pages: 12 });
  assert.equal(pageEst.mode, 'per_page');
  assert.ok(Math.abs(pageEst.base_cost_usd! - 0.06) < 0.0001);

  const freeModel = findIndexModel(index, 'voice-create') ?? findIndexModel(index, 'aihub-file-upload')!;
  const freeEst = await estimateModelCost(freeModel, { params: {} });
  assert.equal(freeEst.mode, 'free');
  assert.equal(freeEst.base_cost_usd, 0);
  assert.equal(freeEst.estimated_cost_usd, 0);
});

test('workflow entity engine preserves ep_/ol_ prefixes verbatim, auto-fills single entity, halts on multi-entity and honors optional entities', async () => {
  const index = loadBundledFallbackIndex();
  const dir = await mkdtemp(join(tmpdir(), 'aihub-entities-'));
  try {
    // 1. Role filtering excludes non-entry by default
    const entryOnly = filterModelsForRole(index.models, new Set(['entry']));
    const allModels = filterModelsForRole(index.models, new Set(['entry', 'setup', 'followup', 'utility']));
    assert.ok(allModels.length > entryOnly.length);
    assert.equal(entryOnly.some(m => m.id === 'suno/extend'), false);
    assert.equal(allModels.some(m => m.id === 'suno/extend'), true);

    // 2. Prefix preservation for ep_ and ol_ entities (Kling / Midjourney / Suno)
    const klingSetup = index.models.find(m => m.workflow?.producesEntity && m.id.startsWith('kling-4.0'))!;
    assert.ok(klingSetup, 'expected a Kling 4.0 producer model in index');
    const extractedPrefix = extractProducedEntities(
      klingSetup.workflow,
      { elements: [{ element_id: 'ep_99887766', name: 'Hero' }], element_id: 'ol_55443322' },
    );
    const allIds = Object.values(extractedPrefix.byType).flat();
    assert.ok(allIds.some(id => id.startsWith('ep_') || id.startsWith('ol_')), `expected ep_/ol_ prefix preserved: ${JSON.stringify(extractedPrefix)}`);

    // 3. Suno 2-track record -> suno/extend stops with selection_required unless entity_index specified
    const sunoMusic = findIndexModel(index, 'suno/music')!;
    const sunoExtend = findIndexModel(index, 'suno/extend')!;
    const sunoStems = findIndexModel(index, 'suno/stems')!;
    const twoTracks = extractProducedEntities(
      sunoMusic.workflow,
      { musics: [{ music_id: 'ep_track_a', title: 'Track A' }, { music_id: 'ol_track_b', title: 'Track B' }] },
    );
    assert.deepEqual(twoTracks.byType.music_id, ['ep_track_a', 'ol_track_b']);

    const recordPath = join(dir, 'task.json');
    await writeJob(recordPath, {
      schema_version: 1,
      protocol: 'v3-async-task',
      local_id: 'suno-local',
      created_at: 'now',
      updated_at: 'now',
      skill: 'aihub-music',
      media: 'audio',
      model: 'suno/music',
      service_url: 'https://api.aihubmax.com',
      credential_id: 'cred',
      output_dir: dir,
      entities: twoTracks.byType,
      submission: {
        state: 'known',
        task: {
          id: 't1',
          task_id: 't1',
          status: 'SUCCESS',
          model: 'suno/music',
          data: { musics: [{ music_id: 'ep_track_a', title: 'Track A' }, { music_id: 'ol_track_b', title: 'Track B' }] },
        },
      },
      files: [],
      failed: [],
    });

    const loadedEntities = await readEntitiesFromRecord(recordPath);
    assert.deepEqual(loadedEntities.byType.music_id, ['ep_track_a', 'ol_track_b']);

    // Without entity_index -> selection_required (never blindly picks first track!)
    const ambiguous = await resolveRequiredEntity(sunoExtend.workflow, {}, { fromRecord: recordPath });
    assert.equal(ambiguous.status, 'selection_required');
    assert.equal(ambiguous.candidates?.length, 2);

    // With entity_index=1 -> resolves exact second ID with ol_ prefix intact
    const chosen = await resolveRequiredEntity(sunoExtend.workflow, {}, { fromRecord: recordPath, entityIndex: 1 });
    assert.equal(chosen.status, 'ok');
    assert.equal(chosen.resolved_entity?.id, 'ol_track_b');

    // Single-entity record auto-fills cleanly
    const singleRecord = join(dir, 'single.json');
    await writeJob(singleRecord, {
      schema_version: 1,
      protocol: 'v3-async-task',
      local_id: 'mj-local',
      created_at: 'now',
      updated_at: 'now',
      skill: 'aihub-image',
      media: 'image',
      model: 'midjourney/imagine',
      service_url: 'https://api.aihubmax.com',
      credential_id: 'cred',
      output_dir: dir,
      entities: { job_id: ['ep_mj_job_42'] },
      submission: { state: 'known', task: { id: 't2', task_id: 't2', status: 'SUCCESS', model: 'midjourney/imagine', data: { job_id: 'ep_mj_job_42' } } },
      files: [],
      failed: [],
    });
    const mjUpscale = findIndexModel(index, 'midjourney/upscale')!;
    const autoFilled = await resolveRequiredEntity(mjUpscale.workflow, {}, { fromRecord: singleRecord });
    assert.equal(autoFilled.status, 'ok');
    assert.equal(autoFilled.resolved_entity?.id, 'ep_mj_job_42');

    // requiresEntityOptional: true (suno/stems) allows external audio_url without from_record
    assert.equal(sunoStems.workflow?.requiresEntityOptional, true);
    const optionalRes = await resolveRequiredEntity(sunoStems.workflow, { audio_url: 'https://example.invalid/song.mp3' }, {});
    assert.equal(optionalRes.status, 'ok');

    // End-to-end selectionPlan with from_record multi-track disambiguation
    const cfg: LoadedConfig = {
      skill: 'aihub-music',
      apiKey: 'fixture',
      baseUrl: 'https://fixture.invalid',
      sources: { AIHUB_API_KEY: 'fixture' },
      modelSelection: { policy: 'auto', sources: {} },
    };
    const planAmbiguous = await selectionPlan(cfg, {
      operation: 'music-followup',
      original_request: 'Extend my song',
      model: 'suno/extend',
      from_record: recordPath,
    });
    assert.equal(planAmbiguous.candidates[0]?.entity_selection_required?.candidates.length, 2);
    const planSelected = await selectionPlan(cfg, {
      operation: 'music-followup',
      original_request: 'Extend track 2',
      model: 'suno/extend',
      from_record: recordPath,
      entity_index: 1,
    });
    assert.equal(planSelected.candidates[0]?.entity_selection_required, undefined);
    const strippedField = sunoExtend.workflow!.requiresEntityField!.replace(/^input\./, '');
    assert.equal(planSelected.candidates[0]?.params?.[strippedField], 'ol_track_b');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('gemini-native image filters out both thought text and thought inlineData images; safe SVG passes download & deliveryCheck', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-gemini-svg-'));
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const thoughtPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const safeSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="24" fill="blue"/></svg>';
  let base = '';
  const server = createServer((req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'gemini-3.1-flash-image-preview' }] }));
    if (req.url === '/api/pricing') return res.end(JSON.stringify({ data: [{ model_name: 'gemini-3.1-flash-image-preview', enable_groups: ['auto'] }], group_ratio: { auto: 1 } }));
    if (req.method === 'POST' && req.url === '/v1beta/models/gemini-3.1-flash-image-preview:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'Hidden internal thinking text' },
              { thought: true, inlineData: { mimeType: 'image/png', data: thoughtPng.toString('base64') } },
              { text: 'Final rendered blue pixel.' },
              { inlineData: { mimeType: 'image/png', data: realPng.toString('base64') } },
            ],
          },
        }],
      }));
      return;
    }
    if (req.url === '/badge.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(safeSvg);
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const cfg: LoadedConfig = {
      skill: 'aihub-image',
      apiKey: 'fixture',
      baseUrl: base,
      sources: { AIHUB_API_KEY: 'fixture' },
    };
    const out = await generate(cfg, {
      media: 'image',
      model: 'gemini-3.1-flash-image-preview',
      params: { contents: [{ role: 'user', parts: [{ text: 'Draw a pixel' }] }] },
      outputDir: dir,
      waitSeconds: 0,
    });
    assert.equal(out.status, 'delivered');
    assert.equal(out.protocol, 'gemini-native');
    const files = out.files as Array<{ path: string; mime_type: string }>;
    assert.equal(files.length, 1, 'thought image must be excluded');
    assert.deepEqual(await readFile(files[0]!.path), realPng);
    assert.equal(out.text, 'Final rendered blue pixel.');

    // Verify safe SVG passes downloadAssets + programChecks
    const dl = await downloadAssets([`${base}/badge.svg`], dir, 'image');
    assert.equal(dl.failed.length, 0);
    const svgSaved = dl.files[0]!;
    assert.equal(svgSaved.mime_type, 'image/svg+xml');
    assert.ok(svgSaved.path.endsWith('.svg'));
    const syntheticRun = {
      plan: {
        request: { operation: 'image-generate', original_request: 'SVG badge', requirements: { output_format: 'svg' } },
      },
    } as unknown as RunRecord;
    const checks = programChecks(syntheticRun, [{ ...svgSaved, id: 'artifact-1', sha256: 'abc' }]);
    assert.ok(checks.every(c => c.verdict === 'matched'));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});
