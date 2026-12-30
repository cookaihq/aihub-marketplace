import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import {
  inspectConfig,
  loadAccountConfig,
  maskApiKey,
  maskSecret,
  type LoadedAccountConfig,
  type LoadedConfig,
} from '../src/config.js';
import { AihubmaxClient } from '../src/apiClient.js';
import {
  AIHUB_KEYS_CONSOLE_URL,
  buildKeyGroupIssue,
  classifyKeyGroupError,
  formatKeyGroupGuidance,
} from '../src/keyGroupError.js';
import { summarizeFeedback } from '../src/userFeedback.js';
import { collectRequestErrors, feedback } from '../src/diagnostics.js';
import { diagnoseUnavailableModel, describe, models } from '../src/models.js';
import { keyListCommand } from '../src/settingCommands.js';
import { fixtureTransport } from './fixture-transport.js';

const exec = promisify(execFile);
const cli = resolve('scripts/aihub.mjs');
const voiceLibraryScript = resolve('scripts/voice-library.mjs');
const TEST_SK_KEY = 'sk-dhjE1234567890k8Dy';
const EXPECTED_MASKED_KEY = 'sk-dhjE**********k8Dy';

async function runCli(
  cwd: string,
  base: string,
  args: string[],
  envExtra: Record<string, string> = {},
) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd,
    env: {
      ...process.env,
      ...fixtureTransport(base),
      AIHUB_API_KEY: '',
      ...envExtra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), process.platform === 'win32' ? 90_000 : 25_000);
  const [code] = await once(child, 'exit');
  clearTimeout(timer);
  assert.ok(!stdout.includes(TEST_SK_KEY) && !stderr.includes(TEST_SK_KEY), 'plaintext API key must never appear in stdout/stderr');
  return { code, stdout, stderr, json: JSON.parse(stdout) as Record<string, any> };
}

test('maskApiKey matches AIhub Console format for sk- long/medium/short keys and preserves maskSecret fallback', async () => {
  assert.equal(maskApiKey('sk-dhjE1234567890k8Dy'), 'sk-dhjE**********k8Dy');
  assert.equal(maskApiKey('sk-123456789'), 'sk-1234**********6789');
  assert.equal(maskApiKey('sk-ab12cd34'), 'sk-ab****34');
  assert.equal(maskApiKey('sk-ab123'), 'sk-ab****23');
  assert.equal(maskApiKey('sk-abcd'), 'sk-****');
  assert.equal(maskApiKey('sk-ab'), 'sk-**');
  assert.equal(maskApiKey('sk-'), '****');
  assert.equal(maskApiKey(''), '');
  // Non-sk- values fall back to maskSecret without breaking PAT masking
  assert.equal(maskApiKey('pat-secret-1234567890abcd'), 'pat-****abcd');
  assert.equal(maskSecret('pat-secret-1234567890abcd'), 'pat-****abcd');
  assert.equal(maskApiKey('shortkey'), '****');

  // inspectConfig masks AIHUB_API_KEY with maskApiKey and keeps AIHUB_ACCESS_TOKEN with maskSecret
  const dir = await mkdtemp(join(tmpdir(), 'aihub-mask-inspect-'));
  try {
    const envPath = join(dir, '.env.local.aihub-studio');
    await writeFile(envPath, `AIHUB_API_KEY=${TEST_SK_KEY}\nAIHUB_ACCESS_TOKEN=pat-secret-1234567890abcd\n`);
    const inspected = inspectConfig({ skill: 'aihub-audio', cwd: dir, homeDirectory: join(dir, 'home'), useGlobalConfig: false, env: {} });
    assert.equal(inspected.fields.AIHUB_API_KEY?.masked, EXPECTED_MASKED_KEY);
    assert.equal(inspected.fields.AIHUB_ACCESS_TOKEN?.masked, 'pat-****abcd');
    assert.ok(!JSON.stringify(inspected).includes(TEST_SK_KEY));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('classifyKeyGroupError accurately matches all 3 upstream group error contracts and never misclassifies ordinary 404/403/503', () => {
  // 1. HTTP 404 model_not_found (EN / zh-CN / zh-TW)
  const m404En = classifyKeyGroupError({
    httpStatus: 404,
    code: 'model_not_found',
    message: 'Model elevenlabs/public-voices is not configured for any group available to this request',
  });
  assert.deepEqual(m404En, {
    kind: 'model_not_configured_in_group',
    http_status: 404,
    code: 'model_not_found',
    model: 'elevenlabs/public-voices',
  });
  const gBuiltin = formatKeyGroupGuidance(m404En!, { keySource: 'environment', maskedKey: EXPECTED_MASKED_KEY });
  assert.doesNotMatch(gBuiltin.reason, /拼写正确/, 'fixed built-in models should not add typo warning');
  assert.match(gBuiltin.next_step, /sk-dhjE\*\*\*\*\*\*\*\*\*\*k8Dy/);
  assert.match(gBuiltin.next_step, /进程环境变量（environment）/);
  assert.match(gBuiltin.next_step, /https:\/\/api\.aihubmax\.com\/keys/);
  assert.match(gBuiltin.next_step, /恢复全局 Auto/);

  const m404Zh = classifyKeyGroupError({
    httpStatus: 404,
    code: 'model_not_found',
    message: '当前请求可用的分组中未配置模型 seedance-2.5',
  });
  assert.equal(m404Zh?.kind, 'model_not_configured_in_group');
  assert.equal(m404Zh?.model, 'seedance-2.5');
  const gCustom = formatKeyGroupGuidance(m404Zh!, { keySource: '/tmp/.env', maskedKey: EXPECTED_MASKED_KEY });
  assert.match(gCustom.reason, /拼写正确/, 'non-builtin models should include gentle model ID spelling note');

  const m404Tw = classifyKeyGroupError({
    httpStatus: 404,
    code: 'model_not_found',
    message: '目前請求可用的分組中未設定模型 gpt-image-2.6-flare',
  });
  assert.equal(m404Tw?.kind, 'model_not_configured_in_group');
  assert.equal(m404Tw?.model, 'gpt-image-2.6-flare');

  // 2. HTTP 403 group permission denied & group deprecated
  assert.deepEqual(
    classifyKeyGroupError({ httpStatus: 403, message: 'No permission to access group image' }),
    { kind: 'group_permission_denied', http_status: 403, group: 'image' },
  );
  assert.deepEqual(
    classifyKeyGroupError({ httpStatus: 403, message: 'No permission to access this group' }),
    { kind: 'group_permission_denied', http_status: 403 },
  );
  assert.deepEqual(
    classifyKeyGroupError({ httpStatus: 403, message: 'Group default has been deprecated' }),
    { kind: 'group_deprecated', http_status: 403, group: 'default' },
  );
  assert.equal(classifyKeyGroupError({ httpStatus: 403, message: '无权访问 seedance 分组' })?.group, 'seedance');
  assert.equal(classifyKeyGroupError({ httpStatus: 403, message: '分组 default 已被弃用' })?.kind, 'group_deprecated');
  assert.equal(classifyKeyGroupError({ httpStatus: 403, message: '无权访问该分组' })?.kind, 'group_permission_denied');

  // 3. HTTP 503 auto groups not enabled
  assert.deepEqual(
    classifyKeyGroupError({ httpStatus: 503, code: 'model_not_found', message: 'auto groups is not enabled', model: 'seedance-2.5' }),
    { kind: 'auto_groups_not_enabled', http_status: 503, code: 'model_not_found', model: 'seedance-2.5' },
  );

  // Negative cases: ordinary 404, generic 403, quota/policy, generic 503 must NEVER match
  for (const nonGroup of [
    { httpStatus: 404, code: 'task_not_found', message: 'Task task-123 not found' },
    { httpStatus: 404, message: '404 page not found' },
    { httpStatus: 404, code: 'not_found', message: 'Resource missing' },
    { httpStatus: 403, code: 'permission_denied', message: 'Access forbidden' },
    { httpStatus: 403, code: 'insufficient_user_quota', message: 'No permission to access group default' },
    { httpStatus: 403, code: 'content_policy_violation', message: 'Content blocked' },
    { httpStatus: 403, code: 'storage_quota_exceeded', message: 'Storage limit' },
    { httpStatus: 503, code: 'service_unavailable', message: 'Upstream temporarily unavailable' },
    { httpStatus: 401, code: 'invalid_api_key', message: 'Invalid token' },
  ]) {
    assert.equal(classifyKeyGroupError(nonGroup), undefined, `must not match: ${JSON.stringify(nonGroup)}`);
  }

  // buildKeyGroupIssue schema
  const issue = buildKeyGroupIssue(m404En!, { keySource: 'C:/project/.env.local.aihub-studio', maskedKey: EXPECTED_MASKED_KEY });
  assert.equal(issue.reason, 'model_not_configured_in_group');
  assert.equal(issue.http_status, 404);
  assert.equal(issue.code, 'model_not_found');
  assert.equal(issue.model, 'elevenlabs/public-voices');
  assert.equal(issue.key_source, 'C:/project/.env.local.aihub-studio');
  assert.equal(issue.masked_key, EXPECTED_MASKED_KEY);
  assert.equal(issue.console_url, AIHUB_KEYS_CONSOLE_URL);
  assert.equal(issue.recommended_group, 'auto');
  assert.deepEqual(issue.recommended_auto_groups, []);
  assert.equal(issue.recommended_cross_group_retry, true);
  assert.match(issue.next_step, /C:\/project\/\.env\.local\.aihub-studio/);
  assert.match(issue.next_step, /sk-dhjE\*\*\*\*\*\*\*\*\*\*k8Dy/);
});

test('CLI voices & upload 404 group errors emit key_group_issue + four-element user_notice with zero /api/pricing calls and clean issue-draft.md', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-key-group-voices-'));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const envFile = join(dir, '.env.local.aihub-studio');
  await writeFile(envFile, `AIHUB_API_KEY=${TEST_SK_KEY}\n`);
  const uploadBin = join(dir, 'sample.bin');
  const uploadJson = join(dir, 'upload.json');
  await writeFile(uploadBin, Buffer.from([1, 2, 3, 4]));
  await writeFile(uploadJson, JSON.stringify({ path: 'sample.bin' }));

  const seenPaths: string[] = [];
  let mode: 'voices404' | 'upload404' | 'plain404' | 'auto503' = 'voices404';
  const server = createServer(async (req, res) => {
    seenPaths.push(`${req.method} ${req.url}`);
    for await (const _chunk of req) { /* drain */ }
    const json = (body: unknown, status: number) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (mode === 'voices404') {
      return json({ error: { code: 'model_not_found', message: 'Model elevenlabs/public-voices is not configured for any group available to this request' } }, 404);
    }
    if (mode === 'upload404') {
      return json({ error: { code: 'model_not_found', message: 'Model aihub-file-upload is not configured for any group available to this request' } }, 404);
    }
    if (mode === 'auto503') {
      return json({ error: { code: 'model_not_found', message: 'auto groups is not enabled' } }, 503);
    }
    return json({ error: { code: 'task_not_found', message: 'Task missing-id not found' } }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. voices -> 404 group error
    const voicesOut = await runCli(dir, base, ['voices', '--skill', 'aihub-audio', '--no-global-config'], { HOME: home, USERPROFILE: home });
    assert.equal(voicesOut.code, 1);
    assert.equal(voicesOut.json.status, 'not_submitted');
    assert.deepEqual(seenPaths, ['POST /v3/task/submit'], 'must not issue extra /api/pricing requests on group failure');
    const issue = voicesOut.json.key_group_issue;
    assert.ok(issue, JSON.stringify(voicesOut.json));
    assert.equal(issue.reason, 'model_not_configured_in_group');
    assert.equal(issue.http_status, 404);
    assert.equal(issue.code, 'model_not_found');
    assert.equal(issue.model, 'elevenlabs/public-voices');
    assert.equal(issue.key_source, envFile);
    assert.equal(issue.masked_key, EXPECTED_MASKED_KEY);
    assert.equal(issue.console_url, AIHUB_KEYS_CONSOLE_URL);
    assert.equal(issue.recommended_group, 'auto');
    assert.deepEqual(issue.recommended_auto_groups, []);
    assert.equal(issue.recommended_cross_group_retry, true);

    const notice = String(voicesOut.json.feedback?.user_notice ?? '');
    assert.ok(notice.includes(envFile), 'user_notice must include effective key source');
    assert.ok(notice.includes(EXPECTED_MASKED_KEY), 'user_notice must include console-masked API key');
    assert.ok(notice.includes(AIHUB_KEYS_CONSOLE_URL), 'user_notice must include console keys URL');
    assert.ok(notice.includes('aihub-setting') && notice.includes('全局 Auto') && notice.includes('恢复全局 Auto'));
    assert.equal(voicesOut.json.feedback?.context?.key_source, envFile);
    assert.equal(voicesOut.json.feedback?.context?.masked_key, EXPECTED_MASKED_KEY);

    // Privacy redline: issue-draft.md allows model_not_found, NEVER includes local key_source or masked_key fingerprint
    const draftPath = String(voicesOut.json.feedback?.issue_draft ?? '');
    assert.ok(draftPath, 'expected issue_draft path');
    const draftText = await readFile(draftPath, 'utf8');
    assert.ok(draftText.includes('model_not_found'), 'PUBLIC_CODES should include model_not_found');
    assert.ok(!draftText.includes(envFile), 'issue-draft.md must never leak local key_source path');
    assert.ok(!draftText.includes(EXPECTED_MASKED_KEY), 'issue-draft.md must never leak masked_key fingerprint');
    assert.ok(!draftText.includes(TEST_SK_KEY), 'issue-draft.md must never leak plaintext key');

    // 2. upload -> 404 group error
    seenPaths.length = 0;
    mode = 'upload404';
    const uploadOut = await runCli(dir, base, ['upload', '--skill', 'aihub-image', '--input-file', uploadJson, '--no-global-config'], { HOME: home, USERPROFILE: home });
    assert.equal(uploadOut.code, 1);
    assert.deepEqual(seenPaths, ['POST /v3/task/submit']);
    assert.equal(uploadOut.json.key_group_issue?.model, 'aihub-file-upload');
    assert.equal(uploadOut.json.key_group_issue?.masked_key, EXPECTED_MASKED_KEY);
    assert.equal(uploadOut.json.key_group_issue?.key_source, envFile);
    assert.doesNotMatch(String(uploadOut.json.feedback?.user_notice), /拼写正确/);

    // 3. 503 auto groups is not enabled -> deterministic non-retryable, single POST, emits key_group_issue
    seenPaths.length = 0;
    mode = 'auto503';
    const auto503Out = await runCli(dir, base, ['voices', '--skill', 'aihub-audio', '--no-global-config'], { HOME: home, USERPROFILE: home });
    assert.equal(auto503Out.code, 1);
    assert.equal(auto503Out.json.status, 'not_submitted');
    assert.equal(seenPaths.length, 1, 'deterministic 503 auto_groups_not_enabled must not retry 3x');
    assert.equal(auto503Out.json.key_group_issue?.reason, 'auto_groups_not_enabled');
    assert.equal(auto503Out.json.key_group_issue?.http_status, 503);
    assert.equal(auto503Out.json.key_group_issue?.masked_key, EXPECTED_MASKED_KEY);

    // 4. Ordinary 404 task_not_found -> must NOT emit key_group_issue
    mode = 'plain404';
    const plainOut = await runCli(dir, base, ['task', '--skill', 'aihub-image', '--task-id', 'missing-id', '--media', 'image', '--output-dir', dir, '--wait-seconds', '0', '--no-global-config'], { HOME: home, USERPROFILE: home });
    assert.equal(plainOut.json.key_group_issue, undefined, 'ordinary 404 must not emit key_group_issue');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('CLI generate, run (404 stop, no_compatible_model, upload_rejected) and models propagate key_source + masked_key + 全局 Auto guidance', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-key-group-chains-'));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const envFile = join(dir, '.env.local.aihub-studio');
  await writeFile(envFile, `AIHUB_API_KEY=${TEST_SK_KEY}\n`);
  const genParams = join(dir, 'gen-params.json');
  await writeFile(genParams, JSON.stringify({ prompt: 'A quiet lake' }));
  const runReq = join(dir, 'run-req.json');
  await writeFile(runReq, JSON.stringify({ operation: 'image-generate', original_request: 'Draw a lake', prompt: 'A quiet lake' }));
  const wav = join(dir, 'clip.wav');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=1', '-ac', '1', wav]);
  const audioReq = join(dir, 'audio-req.json');
  await writeFile(audioReq, JSON.stringify({ operation: 'audio-transcribe', original_request: 'Transcribe clip', inputs: { audios: [wav] } }));

  let scenario: 'submit404' | 'submit403group' | 'v1Missing' | 'models403dep' | 'audioUpload404' = 'submit404';
  const posts: string[] = [];
  const server = createServer(async (req, res) => {
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/v1/models') {
      if (scenario === 'models403dep') {
        return json({ error: { code: 'group_deprecated', message: 'Group default has been deprecated' } }, 403);
      }
      if (scenario === 'v1Missing') {
        return json({ data: [] });
      }
      return json({ data: [{ id: 'gpt-image-2.6-flare' }, { id: 'gpt-image-2.6-sunburst' }, { id: 'paraformer-v2' }] });
    }
    if (req.url === '/api/pricing') {
      return json({
        data: [
          { model_name: 'gpt-image-2.6-flare', quota_type: 1, model_price: 0.05, enable_groups: ['openai'] },
          { model_name: 'gpt-image-2.6-sunburst', quota_type: 1, model_price: 0.08, enable_groups: ['openai'] },
          { model_name: 'paraformer-v2', quota_type: 1, model_price: 0.01, enable_groups: ['alibaba'] },
        ],
        group_ratio: { openai: 1, alibaba: 1 },
      });
    }
    if (req.method === 'POST' && req.url === '/v3/task/submit') {
      const contentType = String(req.headers['content-type'] ?? '');
      for await (const _chunk of req) { /* drain */ }
      posts.push(contentType.includes('multipart') ? 'upload' : 'submit');
      if (scenario === 'audioUpload404') {
        return json({ error: { code: 'model_not_found', message: 'Model aihub-file-upload is not configured for any group available to this request' } }, 404);
      }
      if (scenario === 'submit403group') {
        return json({ error: { code: 'permission_denied', message: 'No permission to access group image' } }, 403);
      }
      return json({ error: { code: 'model_not_found', message: 'Model gpt-image-2.6-flare is not configured for any group available to this request' } }, 404);
    }
    return json({ error: { message: 'not found' } }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const baseEnv = { HOME: home, USERPROFILE: home, AIHUB_IMAGE_MODELS: 'gpt-image-2.6-flare,gpt-image-2.6-sunburst', AIHUB_MODEL_FALLBACK_POLICY: 'auto' };

  try {
    // A. run: first candidate returns 404 group error -> stops without switching to second candidate, emits key_group_issue
    scenario = 'submit404';
    posts.length = 0;
    const run404 = await runCli(dir, base, ['run', '--skill', 'aihub-image', '--request-file', runReq, '--output-dir', join(dir, 'run404'), '--wait-seconds', '0', '--no-global-config'], baseEnv);
    assert.equal(run404.code, 1);
    assert.equal(run404.json.status, 'failed');
    assert.equal(posts.length, 1, 'HTTP 404 group error must stop without switching models or replaying paid request');
    assert.equal(run404.json.key_group_issue?.reason, 'model_not_configured_in_group');
    assert.equal(run404.json.key_group_issue?.model, 'gpt-image-2.6-flare');
    assert.equal(run404.json.key_group_issue?.key_source, envFile);
    assert.equal(run404.json.key_group_issue?.masked_key, EXPECTED_MASKED_KEY);
    assert.match(String(run404.json.feedback?.user_notice), /sk-dhjE\*\*\*\*\*\*\*\*\*\*k8Dy/);
    assert.match(String(run404.json.feedback?.user_notice), /恢复全局 Auto/);

    // B. generate: 403 group permission denied -> emits key_group_issue
    scenario = 'submit403group';
    const gen403 = await runCli(dir, base, ['generate', '--skill', 'aihub-image', '--media', 'image', '--model', 'gpt-image-2.6-flare', '--params-file', genParams, '--output-dir', join(dir, 'gen403'), '--wait-seconds', '0', '--no-global-config'], baseEnv);
    assert.equal(gen403.code, 1);
    assert.equal(gen403.json.key_group_issue?.reason, 'group_permission_denied');
    assert.equal(gen403.json.key_group_issue?.group, 'image');
    assert.equal(gen403.json.key_group_issue?.masked_key, EXPECTED_MASKED_KEY);

    // C. generate & run when /v1/models omits models -> preflight message & no_compatible_model include key_source + masked_key + 全局 Auto
    scenario = 'v1Missing';
    const genPreflight = await runCli(dir, base, ['generate', '--skill', 'aihub-image', '--media', 'image', '--model', 'gpt-image-2.6-flare', '--params-file', genParams, '--output-dir', join(dir, 'genPre'), '--wait-seconds', '0', '--no-global-config'], baseEnv);
    assert.equal(genPreflight.code, 1);
    assert.ok(String(genPreflight.json.error).includes(envFile));
    assert.ok(String(genPreflight.json.error).includes(EXPECTED_MASKED_KEY));
    assert.ok(String(genPreflight.json.error).includes('恢复全局 Auto'));

    const runNoCompat = await runCli(dir, base, ['run', '--skill', 'aihub-image', '--request-file', runReq, '--output-dir', join(dir, 'runNoCompat'), '--wait-seconds', '0', '--no-global-config'], baseEnv);
    assert.equal(runNoCompat.code, 1);
    assert.equal(runNoCompat.json.status, 'no_compatible_model');
    assert.ok(String(runNoCompat.json.result?.reason).includes(EXPECTED_MASKED_KEY));
    assert.ok(String(runNoCompat.json.result?.reason).includes(envFile));
    assert.ok(String(runNoCompat.json.feedback?.user_notice).includes(EXPECTED_MASKED_KEY));
    assert.ok(String(runNoCompat.json.feedback?.user_notice).includes('全局 Auto'));

    // D. models with missing group -> unavailable_in_current_key carries key_source + masked_key + 全局 Auto
    const modelsOut = await runCli(dir, base, ['models', '--skill', 'aihub-image', '--media', 'image', '--no-global-config'], baseEnv);
    assert.equal(modelsOut.code, 0);
    const unavail = modelsOut.json.unavailable_in_current_key as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(unavail) && unavail.length > 0);
    const flareDiag = unavail.find(item => item.model === 'gpt-image-2.6-flare')!;
    assert.equal(flareDiag.key_source, envFile);
    assert.equal(flareDiag.masked_key, EXPECTED_MASKED_KEY);
    assert.match(String(flareDiag.reason), /自动分组顺序/);
    assert.match(String(flareDiag.next_step), /恢复全局 Auto/);

    // E. models when /v1/models returns 403 Group default has been deprecated -> key_group_issue emitted
    scenario = 'models403dep';
    const models403 = await runCli(dir, base, ['models', '--skill', 'aihub-image', '--media', 'image', '--no-global-config'], baseEnv);
    assert.equal(models403.json.status, 'availability_unknown');
    assert.equal(models403.json.key_group_issue?.reason, 'group_deprecated');
    assert.equal(models403.json.key_group_issue?.group, 'default');
    assert.equal(models403.json.key_group_issue?.masked_key, EXPECTED_MASKED_KEY);

    // F. audio-transcribe upload_rejected with inner 404 group error -> emits key_group_issue + four-element feedback
    scenario = 'audioUpload404';
    const audioUpload = await runCli(dir, base, ['run', '--skill', 'aihub-audio', '--request-file', audioReq, '--output-dir', join(dir, 'audioUp404'), '--wait-seconds', '0', '--no-global-config'], {
      HOME: home, USERPROFILE: home, AIHUB_AUDIO_MODELS: 'paraformer-v2',
    });
    assert.equal(audioUpload.json.status, 'upload_rejected');
    assert.equal(audioUpload.json.key_group_issue?.reason, 'model_not_configured_in_group');
    assert.equal(audioUpload.json.key_group_issue?.model, 'aihub-file-upload');
    assert.equal(audioUpload.json.key_group_issue?.key_source, envFile);
    assert.equal(audioUpload.json.key_group_issue?.masked_key, EXPECTED_MASKED_KEY);
    assert.match(String(audioUpload.json.feedback?.user_notice), /sk-dhjE\*\*\*\*\*\*\*\*\*\*k8Dy/);
    assert.match(String(audioUpload.json.feedback?.user_notice), /恢复全局 Auto/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('diagnoseUnavailableModel and describe note reflect custom auto_groups and 全局 Auto guidance', async () => {
  const diag = diagnoseUnavailableModel(
    'seedance-2.5',
    { model_name: 'seedance-2.5', enable_groups: ['bytedance'] },
    new Map(),
    { keySource: 'environment', maskedKey: EXPECTED_MASKED_KEY },
  )!;
  assert.equal(diag.key_source, 'environment');
  assert.equal(diag.masked_key, EXPECTED_MASKED_KEY);
  assert.match(diag.reason, /自动分组顺序/);
  assert.match(diag.next_step, /sk-dhjE\*\*\*\*\*\*\*\*\*\*k8Dy/);
  assert.match(diag.next_step, /https:\/\/api\.aihubmax\.com\/keys/);
  assert.match(diag.next_step, /恢复全局 Auto/);

  const desc = await describe('seedance-2.5');
  assert.match(desc.note, /全局 Auto/);
});

test('settingCommands diagnoses non-full auto_groups gently and formats masked_key identically to AIhub Console', async () => {
  const server = createServer((req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/api/status') return json({ success: true, data: { quota_per_unit: 500_000 } });
    if (req.url === '/api/user/self/groups') return json({ success: true, data: { auto: 'Auto', Codex: 'Codex', elevenlabs: 'ElevenLabs' } });
    if (req.url === '/api/token/auto-groups') return json({ success: true, data: { max_count: 5 } });
    if (req.url?.startsWith('/api/token/')) {
      return json({
        success: true,
        data: {
          items: [
            {
              id: 101,
              name: 'subset_auto_key',
              key: 'dhjE1234567890k8Dy',
              status: 1,
              group: 'auto',
              auto_groups: ['Codex'],
              cross_group_retry: true,
              unlimited_quota: true,
              remain_quota: 0,
              used_quota: 0,
              expired_time: -1,
            },
            {
              id: 102,
              name: 'full_global_auto_key',
              key: 'sk-abcd1234567890wxyz',
              status: 1,
              group: 'auto',
              auto_groups: [],
              cross_group_retry: true,
              unlimited_quota: true,
              remain_quota: 0,
              used_quota: 0,
              expired_time: -1,
            },
          ],
        },
      });
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const acctCfg: LoadedAccountConfig = {
      ...loadAccountConfig({ skill: 'aihub-setting', cwd: process.cwd(), homeDirectory: process.cwd(), env: { AIHUB_ACCESS_TOKEN: 'pat-fixture-12345678' }, useGlobalConfig: false }),
      baseUrl: base,
    };
    const listed = await keyListCommand(acctCfg);
    const keys = listed.keys as Array<Record<string, unknown>>;
    const subset = keys.find(k => k.id === 101)!;
    const full = keys.find(k => k.id === 102)!;
    assert.equal(subset.masked_key, 'sk-dhjE**********k8Dy');
    assert.equal(full.masked_key, 'sk-abcd**********wxyz');
    const subsetWarnings = subset.warnings as string[];
    assert.ok(subsetWarnings.some(w => w.includes('自定义「自动分组顺序」') && w.includes('全局 Auto') && w.includes('auto_groups') && w.includes('404')));
    assert.equal(subset.migration_suggestion, undefined, 'custom auto_groups warning is gentle and must not force deprecated migration_suggestion');
    assert.deepEqual(full.warnings, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
  }
});

test('voice-library.mjs returns console-masked key guidance on 404 group error without leaking plaintext key or raw upstream response body', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-voice-lib-group-'));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const envFile = join(dir, '.env.local.aihub-studio');
  await writeFile(envFile, `AIHUB_API_KEY=${TEST_SK_KEY}\n`);
  const upstreamSentinel = 'RAW-UPSTREAM-INTERNAL-TRACE-DO-NOT-FORWARD';
  let mode: 'group404' | 'plain404' = 'group404';

  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    if (mode === 'group404') {
      res.end(JSON.stringify({
        error: {
          code: 'model_not_found',
          message: `Model elevenlabs/public-voices is not configured for any group available to this request (${upstreamSentinel})`,
        },
      }));
    } else {
      res.end(JSON.stringify({ error: { code: 'not_found', message: `Ordinary 404 ${upstreamSentinel}` } }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const invokePipe = async () => {
    const child = spawn(process.execPath, [voiceLibraryScript], {
      cwd: dir,
      env: { ...process.env, ...fixtureTransport(base), HOME: home, USERPROFILE: home, AIHUB_API_KEY: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.end(JSON.stringify({ project: dir, global_enabled: false, provider: 'elevenlabs' }));
    let out = '';
    let err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    const [code] = await once(child, 'exit');
    return { code, out, err, json: JSON.parse(out) as { error?: string; message?: string } };
  };

  try {
    const groupRes = await invokePipe();
    assert.equal(groupRes.code, 1);
    assert.equal(groupRes.json.error, 'voice_library');
    const msg = groupRes.json.message ?? '';
    assert.ok(msg.includes(envFile), 'browser guidance must include effective key source');
    assert.ok(msg.includes(EXPECTED_MASKED_KEY), 'browser guidance must include console-masked key');
    assert.ok(msg.includes(AIHUB_KEYS_CONSOLE_URL), 'browser guidance must include console keys URL');
    assert.ok(msg.includes('恢复全局 Auto') && msg.includes('auto'));
    assert.ok(!msg.includes(TEST_SK_KEY), 'browser guidance must NEVER contain plaintext API key');
    assert.ok(!msg.includes(upstreamSentinel), 'browser guidance must NEVER forward raw upstream response body');

    mode = 'plain404';
    const plainRes = await invokePipe();
    assert.equal(plainRes.code, 1);
    assert.ok(!String(plainRes.json.message).includes(upstreamSentinel));
    assert.ok(!String(plainRes.json.message).includes('恢复全局 Auto'));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('summarizeFeedback and diagnostics keep issue-draft.md free of key_source and masked_key while preserving user_notice clarity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aihub-draft-privacy-'));
  const localKeyPath = join(root, 'secret-project', '.env.local.aihub-studio');
  const server = createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: {
        code: 'model_not_found',
        message: 'Model elevenlabs/public-voices is not configured for any group available to this request',
      },
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const cfg: LoadedConfig = {
    skill: 'aihub-audio',
    apiKey: TEST_SK_KEY,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sources: { AIHUB_API_KEY: localKeyPath },
  };
  try {
    const fb = await collectRequestErrors(async events => {
      await assert.rejects(new AihubmaxClient(cfg).submitV3Task('elevenlabs/public-voices', { limit: 500, offset: 0 }));
      return feedback(cfg, {
        status: 'not_submitted',
        record: join(root, 'task.json'),
        failure: {
          http_status: 404,
          code: 'model_not_found',
          details: { message: 'Model elevenlabs/public-voices is not configured for any group available to this request' },
          ambiguous: false,
        },
      }, events);
    });
    assert.ok(fb);
    assert.ok(String(fb.user_notice).includes(localKeyPath));
    assert.ok(String(fb.user_notice).includes(EXPECTED_MASKED_KEY));
    const draft = await readFile(String(fb.issue_draft), 'utf8');
    assert.ok(draft.includes('| model_not_found |'));
    assert.ok(!draft.includes(localKeyPath));
    assert.ok(!draft.includes(EXPECTED_MASKED_KEY));
    assert.ok(!draft.includes(TEST_SK_KEY));

    const directSummary = summarizeFeedback(
      {
        status: 'not_submitted',
        failure: {
          http_status: 404,
          code: 'model_not_found',
          details: { message: 'Model elevenlabs/public-voices is not configured for any group available to this request' },
        },
      },
      [],
      'aihub-audio',
      localKeyPath,
      EXPECTED_MASKED_KEY,
    )!;
    assert.equal(directSummary.context?.key_source, localKeyPath);
    assert.equal(directSummary.context?.masked_key, EXPECTED_MASKED_KEY);
    assert.ok(directSummary.user_notice.includes(EXPECTED_MASKED_KEY));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(root, { recursive: true, force: true });
  }
});
