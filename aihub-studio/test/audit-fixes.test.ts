import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { programChecks, type CheckedArtifact } from '../src/deliveryCheck.js';
import { downloadAssets, downloadJsonAssets } from '../src/download.js';
import { validateUploadFileName, FileUploadBody } from '../src/fileUpload.js';
import { validateGenerationSync } from '../src/models.js';
import { inspectConfig, loadConfig, parseEnv, redact } from '../src/config.js';
import { isRealSubpath, sameRealPath } from '../src/pathIdentity.js';
import { createTask, registerOutputs } from '../src/taskInfo.js';
import { mergeTranscripts, transcriptText } from '../src/transcript.js';
import { confirmTokenFor } from '../src/settingCommands.js';
import { agentDefaults } from '../src/agentDefaults.js';
import type { RunRecord } from '../src/runs.js';
import { fixtureTransport } from './fixture-transport.js';

const exec = promisify(execFile);
const TEST_PARENT = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE_ROOT = basename(TEST_PARENT) === '.test-build' ? dirname(TEST_PARENT) : TEST_PARENT;
const CLI = join(PACKAGE_ROOT, 'scripts', 'aihub.mjs');

test('H3 & M7a: deliveryCheck handles non-media sidecars, audio/video output_format, Seedance -1, music soft duration, and tolerance', () => {
  const makeRun = (skill: string, operation: string, requirements: Record<string, unknown>): RunRecord => ({
    schema_version: 1,
    kind: 'aihub-run',
    id: 'run-1',
    created_at: new Date().toISOString(),
    skill,
    service_url: 'https://api.aihubmax.com',
    credential_id: 'cred',
    plan: {
      schema_version: 1,
      source: 'built-in',
      policy: 'auto',
      max_attempts: 3,
      catalog_source: 'bundled',
      request: { operation, requirements },
      candidates: [],
      excluded: [],
    } as unknown as RunRecord['plan'],
    plan_hash: 'h',
    cursor: 0,
    status: 'delivered',
    attempts: [],
    approvals: [],
  });

  // 1. Seedance duration=-1 + mp4 + sidecar json must not fail duration or image-format check.
  const videoRun = makeRun('aihub-video', 'video-generate', { duration: -1, output_format: 'mp4', num_outputs: 1 });
  const videoArtifacts: CheckedArtifact[] = [
    { id: 'artifact-1', url: 'https://example.test/v.mp4', path: '/tmp/v.mp4', bytes: 100, mime_type: 'video/mp4', sha256: 'a', measurements: { width: 1280, height: 720, duration_seconds: 6.2, has_audio: true } },
    { id: 'artifact-2', url: 'https://example.test/meta.json', path: '/tmp/meta.json', bytes: 20, mime_type: 'application/json', sha256: 'b' },
  ];
  const videoChecks = programChecks(videoRun, videoArtifacts);
  assert.ok(videoChecks.every(c => c.verdict === 'matched'), JSON.stringify(videoChecks));
  assert.ok(!videoChecks.some(c => c.id === 'duration-seconds'));
  assert.ok(videoChecks.some(c => c.id === 'video-format' && c.verdict === 'matched'));

  // 2. Music (Suno) skips hard duration mismatch and accepts mp3_44100_128 -> audio/mpeg.
  const musicRun = makeRun('aihub-music', 'music-generate', { duration: 30, output_format: 'mp3_44100_128' });
  const musicArtifacts: CheckedArtifact[] = [
    { id: 'artifact-1', url: 'https://example.test/song.mp3', path: '/tmp/song.mp3', bytes: 100, mime_type: 'audio/mpeg', sha256: 'a', measurements: { duration_seconds: 47.5, has_audio: true } },
  ];
  const musicChecks = programChecks(musicRun, musicArtifacts);
  assert.ok(!musicChecks.some(c => c.id === 'duration-seconds'));
  assert.ok(musicChecks.some(c => c.id === 'audio-format' && c.verdict === 'matched'));

  // 3. Video with explicit duration=5 allows 0.25s tolerance (e.g. 5.18s) and rejects 6.5s.
  const timedRun = makeRun('aihub-video', 'video-generate', { duration: 5 });
  const withinTol = programChecks(timedRun, [{ ...videoArtifacts[0]!, measurements: { width: 1280, height: 720, duration_seconds: 5.18, has_audio: true } }]);
  assert.ok(withinTol.some(c => c.id === 'duration-seconds' && c.verdict === 'matched'));
  const outsideTol = programChecks(timedRun, [{ ...videoArtifacts[0]!, measurements: { width: 1280, height: 720, duration_seconds: 6.5, has_audio: true } }]);
  assert.ok(outsideTol.some(c => c.id === 'duration-seconds' && c.verdict === 'mismatched'));
});

test('M1: unbound CLI commands (models) do not create diagnostic-* directories in cwd on success', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-m1-no-pollute-'));
  const fallbackIndex = await readFile(join(PACKAGE_ROOT, 'catalog', 'fallback-index.json'), 'utf8');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-image-2.6-flare' }] }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/pricing') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ model_name: 'gpt-image-2.6-flare', enable_groups: ['default'] }], group_ratio: { default: 1 } }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/pricing/data/index.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(fallbackIndex);
      return;
    }
    res.writeHead(404).end();
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = { ...process.env, ...fixtureTransport(base), AIHUB_API_KEY: 'synthetic-m1-key', HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') };
    const { stdout } = await exec(process.execPath, [CLI, 'models', '--skill', 'aihub-image', '--media', 'image', '--no-global-config'], { cwd: dir, env, timeout: 30_000 });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.status, 'ok');
    const entries = await readdir(dir);
    assert.ok(!entries.includes('data'), `models must not create data/aihub-studio/diagnostic-* on success; got ${entries.join(',')}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('H8a & TaskInfo: path helpers handle missing leaf dirs and registerOutputs rejects extended auxiliary records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-h8a-'));
  const origCwd = process.cwd();
  try {
    assert.equal(await isRealSubpath(dir, join(dir, 'missing-sub', 'task.json')), true);
    assert.equal(await isRealSubpath(dir, resolve(dir, '..', 'outside', 'task.json')), false);
    assert.equal(await sameRealPath(join(dir, 'missing', 'a.json'), join(dir, 'missing', 'a.json')), true);

    process.chdir(dir);
    const { root, record } = await createTask(join(dir, 'out'), 'aihub-image', 'aihub-run', 'run.json');
    for (const aux of ['gemini-native.json', 'openai-image.json', 'transcription.json', 'voice-create.json', 'issue-draft.md', 'request-context.json']) {
      const auxPath = join(root, aux);
      await writeFile(auxPath, '{}');
      await assert.rejects(() => registerOutputs(record, [auxPath]), /Register final output files only/);
    }
  } finally {
    process.chdir(origCwd);
    await rm(dir, { recursive: true, force: true });
  }
});

test('M5: download rejects HTTP redirects and fileUpload validates whitespace names and escapes backslashes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-m5-'));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/redirect.json') {
      res.writeHead(302, { Location: '/target.json' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jsonRes = await downloadJsonAssets([`${base}/redirect.json`], dir);
    assert.equal(jsonRes.files.length, 0);
    assert.equal(jsonRes.failed.length, 1);

    const mediaRes = await downloadAssets([`${base}/redirect.json`], dir, 'image');
    assert.equal(mediaRes.files.length, 0);
    assert.equal(mediaRes.failed.length, 1);

    assert.throws(() => validateUploadFileName('   '), /valid file name/);
    assert.throws(() => validateUploadFileName(' .. '), /valid file name/);
    const sample = join(dir, 'real.bin');
    await writeFile(sample, 'abc');
    const body = new FileUploadBody(sample, 3, 0, { file_name: 'custom.bin' });
    assert.equal((body.evidence.file as { filename: string }).filename, 'custom.bin');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('Config & Models & Transcript & Canonical fixes', async () => {
  // parseEnv single quote does not collapse to empty string
  assert.equal(parseEnv('AIHUB_API_KEY="').AIHUB_API_KEY, '"');
  assert.equal(parseEnv("AIHUB_API_KEY='").AIHUB_API_KEY, "'");

  // redact sorts longest secrets first and redacts non-http URL credentials
  const redacted = redact('secret=abc123456 socks5://u:pass@proxy.local:1080', ['abc', 'abc123456']);
  assert.equal(redacted, 'secret=[redacted] socks5://u:***@proxy.local:1080');

  // config-check validates selection keys and preserves expected_absolute_config_directory in credentialsOnly
  const dir = await mkdtemp(join(tmpdir(), 'aihub-cfg-fixes-'));
  try {
    const rep = inspectConfig({
      skill: 'aihub-image', cwd: dir, homeDirectory: join(dir, 'h'),
      env: { AIHUB_API_KEY: 'k', AIHUB_MODEL_FALLBACK_POLICY: 'bogus', AIHUB_GLOBAL_CONFIG_DIR: 'relative/path' },
    });
    assert.equal(rep.status, 'configuration_required');
    assert.ok(rep.problems.some(p => p.key === 'AIHUB_MODEL_FALLBACK_POLICY'));
    const credOnly = inspectConfig({
      skill: 'aihub-image', cwd: dir, homeDirectory: join(dir, 'h'),
      env: { AIHUB_API_KEY: 'k', AIHUB_GLOBAL_CONFIG_DIR: 'relative/path' },
    }, true);
    assert.equal(credOnly.status, 'configuration_required');
    assert.ok(credOnly.problems.some(p => p.reason === 'expected_absolute_config_directory'));
    assert.throws(() => loadConfig({
      skill: 'aihub-image', cwd: dir, homeDirectory: join(dir, 'h'),
      env: { AIHUB_API_KEY: 'k', AIHUB_MODEL_FALLBACK_POLICY: 'bogus' },
    }), /AIHUB_MODEL_FALLBACK_POLICY/);

    // agentDefaults action='preference' succeeds even when settings.json is corrupt
    const badSettings = join(dir, 'settings.json');
    await writeFile(badSettings, '{not json');
    const pref = agentDefaults({ agent: 'codex', action: 'preference', cwd: dir, homeDirectory: join(dir, 'h'), settingsPath: badSettings, env: {} });
    assert.equal(pref.agent, 'codex');
    assert.equal(typeof pref.config_dir, 'string');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // models.ts unknown parameter rejection on gpt-image-2.5 / seedance-2.5
  assert.throws(() => validateGenerationSync('image', 'gpt-image-2.5-flare', { prompt: 'cat', complexity: 'high' }), /does not support parameter complexity/);
  assert.throws(() => validateGenerationSync('video', 'seedance-2.5', { prompt: 'wave', unknown_flag: 1 }), /does not support parameter unknown_flag/);

  // transcriptText skips metadata keys and joinWords inserts space after punctuation
  assert.equal(transcriptText({ status: 'ok', model: 'paraformer-v2', transcripts: [{ text: 'hello' }] }), 'hello');
  const merged = mergeTranscripts([{
    part: { index: 0, source_index: 0, path: 'p.wav', start: 0, end: 5, core_start: 0, core_end: 5, boundary: 'whole', bytes: 10, duration: 5, sha256: 'x', sample_rate: 16000, channels: 1, format: 'wav' },
    global_start: 0,
    results: [{
      transcripts: [{
        channel_id: 0,
        sentences: [{
          text: 'Hello, world',
          begin_time: 0,
          end_time: 1000,
          words: [
            { text: 'Hello,', begin_time: 0, end_time: 500 },
            { text: 'world', begin_time: 500, end_time: 1000 },
          ],
        }],
      }],
    }],
  }]);
  assert.equal(merged.text, 'Hello, world');

  // confirmTokenFor ignores undefined keys deterministically
  const cfg = { skill: 'aihub-setting', baseUrl: 'https://api.aihubmax.com', accessToken: 'pat', sources: { AIHUB_ACCESS_TOKEN: 'env' }, directories: {} as never, globalEnabled: true };
  assert.equal(confirmTokenFor(cfg, 'update', { a: 1, b: undefined }), confirmTokenFor(cfg, 'update', { a: 1 }));
});

test('CLI parse supports --key=value and rejects prototype command names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-cli-parse-'));
  try {
    const res = await exec(process.execPath, [CLI, 'config-check', '--skill=aihub-image', '--no-global-config'], {
      cwd: dir,
      env: { ...process.env, AIHUB_API_KEY: 'synthetic-eq-key', HOME: join(dir, 'h'), USERPROFILE: join(dir, 'h') },
    });
    assert.equal(JSON.parse(res.stdout).status, 'ok');
    await assert.rejects(exec(process.execPath, [CLI, 'toString', '--skill=aihub-image'], { cwd: dir }), (error: unknown) => {
      assert.match(JSON.parse((error as { stdout: string }).stdout).error, /Unknown command/);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
