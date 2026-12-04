import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import {
  inspectConfig,
  loadAccountConfig,
  loadConfig,
  maskSecret,
  maskWebhookUrl,
  validateFeishuWebhookUrl,
  type LoadedAccountConfig,
} from '../src/config.js';
import { AccountApiError } from '../src/accountClient.js';
import {
  DUAL_QUOTA_EXPLANATION,
  TEAM_AGENT_AUTO_GROUPS,
  balanceCheckCommand,
  keyCreateCommand,
  keyDeleteCommand,
  keyListCommand,
  keyRevealCommand,
  keyStatusCommand,
  keyUpdateCommand,
} from '../src/settingCommands.js';
import { openConfigEditor } from '../src/editorFallback.js';
import { agentDefaults } from '../src/agentDefaults.js';
import { assertPrivateFile } from './private-permissions.js';

interface MockToken {
  id: number;
  name: string;
  key: string;
  status: number;
  group: string;
  auto_groups: string[];
  cross_group_retry: boolean;
  unlimited_quota: boolean;
  remain_quota: number;
  used_quota: number;
  expired_time: number;
  allow_user_quota_query: boolean;
  model_limits_enabled: boolean;
  model_limits: string;
  allow_ips?: string;
}

test('PAT and API Key stay isolated, legacy keys are silently ignored, and masking hides sensitive tails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-setting-cfg-'));
  const home = join(dir, 'home');
  const project = join(dir, 'project');
  await mkdir(join(home, '.config', 'aihub-studio'), { recursive: true });
  await mkdir(project);
  const globalEnv = join(home, '.config', 'aihub-studio', '.env');
  const pat = 'pat-secret-1234567890abcd';
  const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook-tail-9999';
  await writeFile(
    globalEnv,
    [
      `AIHUB_ACCESS_TOKEN=${pat}`,
      `AIHUB_FEISHU_WEBHOOK_URL=${hook}`,
      'AIHUB_UNDERSTANDING_MODELS=gemini-4-hydrogen',
      'AIHUB_RESULT_CHECK_ENABLED=true',
      'AIHUB_BASE_URL=https://legacy.invalid',
    ].join('\n') + '\n',
  );
  try {
    // aihub-setting loads PAT without requiring AIHUB_API_KEY
    const acct = loadAccountConfig({ skill: 'aihub-setting', cwd: project, homeDirectory: home, env: {} });
    assert.equal(acct.accessToken, pat);
    assert.equal(acct.feishuWebhookUrl, hook);
    assert.equal(acct.sources.AIHUB_ACCESS_TOKEN, globalEnv);
    assert.equal(acct.sources.AIHUB_FEISHU_WEBHOOK_URL, globalEnv);

    // Creation skills still require AIHUB_API_KEY (cannot borrow PAT!) and silently ignore legacy keys
    assert.throws(() => loadConfig({ skill: 'aihub-image', cwd: project, homeDirectory: home, env: {} }), /AIHUB_API_KEY/);
    const imgCfg = loadConfig({ skill: 'aihub-image', cwd: project, homeDirectory: home, env: { AIHUB_API_KEY: 'sk-biz-12345678' } });
    assert.equal(imgCfg.baseUrl, 'https://api.aihubmax.com');

    // Inspection masks PAT and webhook token
    const inspected = inspectConfig({ skill: 'aihub-setting', cwd: project, homeDirectory: home, env: {} }, true);
    const json = JSON.stringify(inspected);
    assert.ok(!json.includes(pat));
    assert.ok(!json.includes('secret-hook-tail-9999'));
    assert.equal(maskSecret(pat), 'pat-****abcd');
    assert.ok(!maskWebhookUrl(hook).includes('secret-hook-tail-9999'));
    assert.equal(validateFeishuWebhookUrl(hook), true);
    assert.equal(validateFeishuWebhookUrl('http://open.feishu.cn/open-apis/bot/v2/hook/insecure1234'), false);
    assert.equal(validateFeishuWebhookUrl('https://evil.example.com/open-apis/bot/v2/hook/abcdef1234'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('aihub-setting full lifecycle: scope denied, list/inspect deprecated groups, create presets & verbatim names, reveal gate, update/status/delete, balance + Feishu webhook', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-setting-lifecycle-'));
  const home = join(dir, 'home');
  const project = join(dir, 'project');
  await mkdir(join(home, '.config', 'aihub-studio'), { recursive: true });
  await mkdir(join(home, 'Downloads'), { recursive: true });
  await mkdir(project);
  const globalEnv = join(home, '.config', 'aihub-studio', '.env');
  const pat = 'pat-synthetic-token-abcdef12';
  await writeFile(globalEnv, `# Keep my comment\nAIHUB_ACCESS_TOKEN=${pat}\n`);

  let nextId = 10;
  let forceScopeDenied = false;
  let userQuota = 2_500_000; // $5.00 when quota_per_unit = 500000
  const seenHeaders: Array<Record<string, string | string[] | undefined>> = [];
  const revealCalls: number[] = [];
  const putRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const feishuPayloads: Array<Record<string, unknown>> = [];

  const tokens = new Map<number, MockToken>([
    [1, {
      id: 1, name: 'legacy_old_key', key: 'sk-legacy1234567890abcd', status: 1,
      group: 'default', auto_groups: [], cross_group_retry: false,
      unlimited_quota: true, remain_quota: 0, used_quota: 500_000,
      expired_time: -1, allow_user_quota_query: true,
      model_limits_enabled: false, model_limits: '',
    }],
  ]);

  const apiServer = createServer(async (req, res) => {
    seenHeaders.push(req.headers);
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    // PAT requests MUST NOT send New-Api-User!
    assert.equal(req.headers['new-api-user'], undefined, 'PAT requests must never include New-Api-User header');
    if (req.url !== '/api/status') {
      assert.equal(req.headers.authorization, `Bearer ${pat}`);
    }

    if (forceScopeDenied) {
      return json({
        success: false,
        code: 'ACCESS_TOKEN_SCOPE_DENIED',
        message: 'missing required scope: api_key:write',
        missing_scopes: ['api_key:write'],
      }, 403);
    }

    let raw = '';
    if (req.method === 'POST' || req.method === 'PUT') {
      for await (const chunk of req) raw += chunk;
    }
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    const url = req.url ?? '';

    if (req.method === 'GET' && url === '/api/status') {
      return json({ success: true, data: { quota_per_unit: 500_000 } });
    }
    if (req.method === 'GET' && url === '/api/user/self') {
      return json({ success: true, data: { id: 7, username: 'owner', quota: userQuota, used_quota: 1_000_000, group: 'auto' } });
    }
    if (req.method === 'GET' && url === '/api/user/self/groups') {
      return json({
        success: true,
        data: {
          auto: { desc: 'Auto', ratio: 1 },
          'seedance-cheap1': { desc: 'Cheap', ratio: 0.4 },
          Codex: { desc: 'Codex', ratio: 1 },
          'Claude-Max': { desc: 'Claude', ratio: 1 },
          Gemini_CLI: { desc: 'Gemini', ratio: 1 },
        },
      });
    }
    if (req.method === 'GET' && url === '/api/token/auto-groups') {
      return json({ success: true, data: { max_count: 3, groups: ['Codex', 'Claude-Max', 'Gemini_CLI', 'seedance-cheap1'] } });
    }
    if (req.method === 'GET' && url.startsWith('/api/token/search')) {
      const kw = new URL(url, 'http://localhost').searchParams.get('keyword') ?? '';
      const matched = [...tokens.values()].filter(t => t.name.includes(kw));
      return json({ success: true, data: matched });
    }
    if (req.method === 'GET' && (url === '/api/token/' || url.startsWith('/api/token/?'))) {
      return json({ success: true, data: { items: [...tokens.values()], total: tokens.size } });
    }
    const singleGet = /^\/api\/token\/(\d+)$/.exec(url);
    if (req.method === 'GET' && singleGet) {
      const found = tokens.get(Number(singleGet[1]));
      if (!found) return json({ success: false, message: 'not found' }, 404);
      return json({ success: true, data: found });
    }
    if (req.method === 'POST' && url === '/api/token/') {
      const id = nextId++;
      const fullKey = `created-key-secret-${id}-xyz9`; // intentionally without sk- to verify defensive sk- prefixing!
      const token: MockToken = {
        id,
        name: String(body.name),
        key: fullKey,
        status: 1,
        group: String(body.group ?? 'auto'),
        auto_groups: Array.isArray(body.auto_groups) ? body.auto_groups as string[] : [],
        cross_group_retry: Boolean(body.cross_group_retry),
        unlimited_quota: Boolean(body.unlimited_quota),
        remain_quota: Number(body.remain_quota ?? 0),
        used_quota: 0,
        expired_time: Number(body.expired_time ?? -1),
        allow_user_quota_query: Boolean(body.allow_user_quota_query),
        model_limits_enabled: Boolean(body.model_limits_enabled),
        model_limits: String(body.model_limits ?? ''),
        allow_ips: typeof body.allow_ips === 'string' ? body.allow_ips : undefined,
      };
      tokens.set(id, token);
      return json({ success: true, data: { id } });
    }
    const revealMatch = /^\/api\/token\/(\d+)\/key$/.exec(url);
    if (req.method === 'POST' && revealMatch) {
      const id = Number(revealMatch[1]);
      revealCalls.push(id);
      const found = tokens.get(id);
      if (!found) return json({ success: false, message: 'not found' }, 404);
      return json({ success: true, data: { key: found.key } });
    }
    if (req.method === 'PUT' && url.startsWith('/api/token/')) {
      putRequests.push({ url, body });
      const id = Number(body.id);
      const existing = tokens.get(id);
      if (!existing) return json({ success: false, message: 'not found' }, 404);
      if (url.includes('status_only=true')) {
        existing.status = Number(body.status);
      } else {
        Object.assign(existing, body);
      }
      return json({ success: true, data: existing });
    }
    const delMatch = /^\/api\/token\/(\d+)$/.exec(url);
    if (req.method === 'DELETE' && delMatch) {
      tokens.delete(Number(delMatch[1]));
      return json({ success: true });
    }
    return json({ success: false, message: `Unhandled ${req.method} ${url}` }, 404);
  });

  const feishuServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    feishuPayloads.push(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, msg: 'success' }));
  });

  apiServer.listen(0, '127.0.0.1');
  feishuServer.listen(0, '127.0.0.1');
  await Promise.all([once(apiServer, 'listening'), once(feishuServer, 'listening')]);
  const apiBase = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;
  const feishuPort = (feishuServer.address() as AddressInfo).port;

  // Redirect fetch to mock feishu server for official https://open.feishu.cn hook URL
  const origFetch = globalThis.fetch;
  const officialHook = 'https://open.feishu.cn/open-apis/bot/v2/hook/synthetic-hook-token';
  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === officialHook) {
      return origFetch(`http://127.0.0.1:${feishuPort}/hook`, init);
    }
    return origFetch(input, init);
  };

  const acctCfg: LoadedAccountConfig = {
    ...loadAccountConfig({ skill: 'aihub-setting', cwd: project, homeDirectory: home, env: {} }),
    baseUrl: apiBase,
    feishuWebhookUrl: officialHook,
  };

  try {
    // 1. ACCESS_TOKEN_SCOPE_DENIED produces actionable scope guidance
    forceScopeDenied = true;
    await assert.rejects(
      keyListCommand(acctCfg),
      (err: unknown) => err instanceof AccountApiError && err.code === 'ACCESS_TOKEN_SCOPE_DENIED' && err.missingScope === 'api_key:write',
    );
    forceScopeDenied = false;

    // 2. key-list detects deprecated 'default' group and cross_group_retry=false
    const listed = await keyListCommand(acctCfg);
    assert.equal(listed.deprecated_group_keys_count, 1);
    assert.match(String(listed.deprecated_warning), /即将退役分组/);
    const legacyRow = (listed.keys as Array<Record<string, unknown>>)[0]!;
    assert.deepEqual(legacyRow.deprecated_groups, ['default']);
    assert.ok((legacyRow.warnings as string[]).some(w => w.includes('key-update')));

    // 3. key-create personal preset: preview -> confirm -> writes global .env preserving comment & PAT, never prints plaintext
    const pPreview = await keyCreateCommand(acctCfg, { mode: 'personal', home_directory: home, cwd: project });
    assert.equal(pPreview.status, 'confirmation_required');
    const pToken = String(pPreview.confirm_token);
    const pCreated = await keyCreateCommand(acctCfg, { mode: 'personal', home_directory: home, cwd: project }, { confirm: pToken });
    assert.equal(pCreated.status, 'ok');
    assert.ok(!JSON.stringify(pCreated).includes('created-key-secret-10-xyz9'), 'plaintext key must never appear in stdout JSON');
    const savedEnv = await readFile(globalEnv, 'utf8');
    assert.ok(savedEnv.includes('# Keep my comment'));
    assert.ok(savedEnv.includes(`AIHUB_ACCESS_TOKEN=${pat}`));
    assert.ok(savedEnv.includes('AIHUB_API_KEY="sk-created-key-secret-10-xyz9"'), 'defensive sk- prefix must be applied');
    assert.equal(loadConfig({ skill: 'aihub-image', cwd: project, homeDirectory: home, env: {} }).apiKey, 'sk-created-key-secret-10-xyz9');
    const createdToken = tokens.get(10)!;
    assert.equal(createdToken.name, 'studio_aihub');
    assert.equal(createdToken.group, 'auto');
    assert.deepEqual(createdToken.auto_groups, []);
    assert.equal(createdToken.cross_group_retry, true);

    // 4. Verbatim custom name preservation (no forced suffix!) + team-aihub & team-agent presets + dual-quota explanation
    const deliveryFile = join(dir, 'team-delivery.txt');
    const batchReq = {
      delivery_file: deliveryFile,
      home_directory: home,
      cwd: project,
      items: [
        { mode: 'team-aihub' as const, name: 'alice-exact-name', quota_usd: 20 },
        { mode: 'team-agent' as const, recipient: 'bob' },
      ],
    };
    const teamPreview = await keyCreateCommand(acctCfg, batchReq);
    assert.equal(teamPreview.status, 'confirmation_required');
    assert.equal(teamPreview.dual_quota_explanation, DUAL_QUOTA_EXPLANATION);
    const previewItems = teamPreview.items as Array<{ payload: Record<string, unknown> }>;
    assert.equal(previewItems[0]?.payload.name, 'alice-exact-name', 'explicit custom name must be preserved verbatim');
    assert.equal(previewItems[0]?.payload.allow_user_quota_query, false);
    assert.equal(previewItems[0]?.payload.remain_quota, 20 * 500_000);
    assert.equal(previewItems[1]?.payload.name, 'bob_agent');
    assert.deepEqual(previewItems[1]?.payload.auto_groups, [...TEAM_AGENT_AUTO_GROUPS]);
    assert.equal(previewItems[1]?.payload.allow_user_quota_query, false);

    const teamCreated = await keyCreateCommand(acctCfg, batchReq, { confirm: String(teamPreview.confirm_token) });
    assert.equal(teamCreated.status, 'ok');
    assert.ok(!JSON.stringify(teamCreated).includes('created-key-secret-'));
    await assertPrivateFile(deliveryFile);
    const deliveryText = await readFile(deliveryFile, 'utf8');
    assert.ok(deliveryText.includes('alice-exact-name'));
    assert.ok(deliveryText.includes('bob_agent'));
    assert.ok(deliveryText.includes('sk-created-key-secret-11-xyz9'));
    assert.ok(deliveryText.includes(DUAL_QUOTA_EXPLANATION));

    // 5. Custom auto_groups exceeding max_count (3) rejected
    await assert.rejects(
      keyCreateCommand(acctCfg, {
        mode: 'custom',
        name: 'too-many-groups',
        group: 'auto',
        auto_groups: ['Codex', 'Claude-Max', 'Gemini_CLI', 'seedance-cheap1'],
      }),
      /max_count|上限/,
    );

    // 6. key-reveal: preview defaults to ~/Downloads/<name>.txt WITHOUT calling POST /api/token/{id}/key
    const revealsBefore = revealCalls.length;
    const revPreview = await keyRevealCommand(acctCfg, { keyName: 'studio_aihub', homeDirectory: home });
    assert.equal(revPreview.status, 'confirmation_required');
    assert.equal(revealCalls.length, revealsBefore, 'key-reveal preview must NEVER call remote reveal API');
    assert.equal(revPreview.target_directory, join(home, 'Downloads'));
    assert.equal(revPreview.target_path, join(home, 'Downloads', 'studio_aihub.txt'));

    const revDone = await keyRevealCommand(acctCfg, { keyName: 'studio_aihub', homeDirectory: home, confirm: String(revPreview.confirm_token) });
    assert.equal(revDone.status, 'ok');
    assert.equal(revealCalls.length, revealsBefore + 1);
    assert.ok(!JSON.stringify(revDone).includes('created-key-secret-10-xyz9'));
    await assertPrivateFile(String(revDone.target_path));
    const revealedFile = await readFile(String(revDone.target_path), 'utf8');
    assert.ok(revealedFile.includes('sk-created-key-secret-10-xyz9'));

    // 7. key-update migrates legacy key #1 to Auto via PUT /api/token/ preserving untouched fields
    const updReq = { group: 'auto', auto_groups: [], cross_group_retry: true };
    const updPreview = await keyUpdateCommand(acctCfg, 1, updReq);
    assert.equal(updPreview.status, 'confirmation_required');
    const updDone = await keyUpdateCommand(acctCfg, 1, updReq, { confirm: String(updPreview.confirm_token) });
    assert.equal(updDone.status, 'ok');
    assert.equal(putRequests.at(-1)?.url, '/api/token/');
    assert.equal(tokens.get(1)?.group, 'auto');
    assert.equal(tokens.get(1)?.cross_group_retry, true);
    assert.equal(tokens.get(1)?.name, 'legacy_old_key');

    // 8. key-status disables key #1 via PUT /api/token/?status_only=true
    const stPreview = await keyStatusCommand(acctCfg, 1, 'disable');
    const stDone = await keyStatusCommand(acctCfg, 1, 'disable', { confirm: String(stPreview.confirm_token) });
    assert.equal(stDone.status, 'ok');
    assert.equal(putRequests.at(-1)?.url, '/api/token/?status_only=true');
    assert.equal(tokens.get(1)?.status, 2);

    // 9. key-delete removes key #1 and confirms absence
    const delPreview = await keyDeleteCommand(acctCfg, 1);
    assert.equal(delPreview.status, 'confirmation_required');
    const delDone = await keyDeleteCommand(acctCfg, 1, { confirm: String(delPreview.confirm_token) });
    assert.equal(delDone.status, 'ok');
    assert.equal(tokens.has(1), false);

    // 10. balance-check: silent when above threshold, notifies Feishu when below threshold, zero secrets in payload
    userQuota = 10_000_000; // $20
    const balOk = await balanceCheckCommand(acctCfg, { thresholdUsd: 10, notifyFeishu: true });
    assert.equal(balOk.below_threshold, false);
    assert.equal(feishuPayloads.length, 0);

    userQuota = 2_500_000; // $5
    const balLow = await balanceCheckCommand(acctCfg, { thresholdUsd: 10, notifyFeishu: true });
    assert.equal(balLow.below_threshold, true);
    assert.equal(feishuPayloads.length, 1);
    const sentText = JSON.stringify(feishuPayloads[0]);
    assert.ok(sentText.includes('AIhub') && sentText.includes('余额'));
    assert.ok(!sentText.includes(pat) && !sentText.includes('sk-'));

    const testHook = await balanceCheckCommand(acctCfg, { testWebhook: true });
    assert.equal(testHook.status, 'ok');
    assert.equal(feishuPayloads.length, 2);
  } finally {
    globalThis.fetch = origFetch;
    apiServer.closeAllConnections();
    feishuServer.closeAllConnections();
    await Promise.all([
      new Promise<void>(r => apiServer.close(() => r())),
      new Promise<void>(r => feishuServer.close(() => r())),
    ]);
    await rm(dir, { recursive: true, force: true });
  }
});

test('config-open-editor creates private file, launches mocked editor and returns L3 path + template on failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-open-editor-'));
  const home = join(dir, 'home');
  const project = join(dir, 'project');
  await mkdir(home);
  await mkdir(project);
  try {
    const launched: Array<{ cmd: string; args: string[] }> = [];
    const okRes = await openConfigEditor({
      skill: 'aihub-setting',
      target: 'global',
      fields: ['AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL'],
      cwd: project,
      homeDirectory: home,
      env: {},
      spawnEditor: async (cmd, args) => { launched.push({ cmd, args }); return { ok: true }; },
    });
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.editor_launched, true);
    assert.equal(okRes.created, true);
    assert.equal(launched.length, 1);
    assert.ok(okRes.template.includes('AIHUB_ACCESS_TOKEN='));
    assert.ok(okRes.template.includes('AIHUB_FEISHU_WEBHOOK_URL='));
    await assertPrivateFile(okRes.target_path);

    // L3 fallback when editor fails to launch
    const failRes = await openConfigEditor({
      skill: 'aihub-setting',
      target: 'global',
      fields: ['AIHUB_ACCESS_TOKEN'],
      cwd: project,
      homeDirectory: home,
      env: {},
      spawnEditor: async () => ({ ok: false, error: 'headless environment' }),
    });
    assert.equal(failRes.status, 'ok');
    assert.equal(failRes.editor_launched, false);
    assert.equal(failRes.launch_error, 'headless environment');
    assert.equal(failRes.target_path, okRes.target_path);
    assert.ok(failRes.template.includes('AIHUB_ACCESS_TOKEN='));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('default-skills detects installed legacy aihub-understanding rules and flags upgrade_recommended', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-defaults-upgrade-'));
  const codexDir = join(dir, 'codex');
  await mkdir(codexDir);
  await writeFile(
    join(codexDir, 'AGENTS.md'),
    '<!-- aihub-studio:default-skills v1 -->\n默认使用 `aihub-understanding` 分析音视频。\n<!-- /aihub-studio:default-skills -->\n',
  );
  try {
    const check = agentDefaults({ agent: 'codex', action: 'check', configDir: codexDir, globalEnabled: true });
    assert.equal(check.upgrade_recommended, true);
    assert.ok(Array.isArray(check.legacy_markers) && check.legacy_markers.includes('aihub-understanding'));
    assert.match(String(check.next_step), /aihub-understanding/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
