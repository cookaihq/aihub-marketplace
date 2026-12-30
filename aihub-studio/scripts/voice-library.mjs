// Private UI pipe: configuration values and remote error bodies never reach the browser.
import {loadVoiceLibrary, voiceLibraryIdentity, VoiceCatalogueError} from '../dist/voiceLibrary.js';
import {ApiError} from '../dist/apiClient.js';
import {maskApiKey, redact, resolveConfiguration} from '../dist/config.js';
import {classifyKeyGroupError, formatKeyGroupGuidance} from '../dist/keyGroupError.js';
import {homedir} from 'node:os';
let input = '';
for await (const chunk of process.stdin) input += chunk;
let parsedOptions = null;
try {
  const options = JSON.parse(input);
  parsedOptions = options;
  if (options.provider !== undefined && !['minimax', 'elevenlabs'].includes(options.provider)) throw new Error('provider');
  if (options.operation === 'cache-identity') {
    const resolved = resolveConfiguration({cwd: options.project, useGlobalConfig: options.global_enabled, skill: 'aihub-audio'});
    if (resolved.inspection.problems.some(p => p.reason === 'unreadable')) throw new Error('configuration');
    const key = resolved.values.AIHUB_API_KEY;
    if (!key) throw new Error('missing_key');
    // The service uses an account-bound gateway key. Hash it with the provider,
    // service and exact fixed query; neither the cache nor its filename stores it.
    const identity = voiceLibraryIdentity(key, options.provider);
    process.stdout.write(JSON.stringify({identity, home_directory: homedir()}));
  } else {
    const voices = await loadVoiceLibrary({cwd: options.project, useGlobalConfig: options.global_enabled}, options.provider, options.expected_identity);
    process.stdout.write(JSON.stringify({voices}));
  }
} catch (error) {
  const status = error instanceof ApiError ? error.status : 0;
  let keySource;
  let maskedKey;
  let rawKey;
  if (parsedOptions && error instanceof ApiError) {
    try {
      const resolved = resolveConfiguration({cwd: parsedOptions.project, useGlobalConfig: parsedOptions.global_enabled, skill: 'aihub-audio'});
      rawKey = resolved.values.AIHUB_API_KEY;
      keySource = resolved.sources.AIHUB_API_KEY;
      maskedKey = rawKey ? maskApiKey(rawKey) : undefined;
    } catch { /* Never block fallback error formatting. */ }
  }
  const upstreamMessage = error instanceof ApiError
    ? (typeof error.details?.message === 'string' ? error.details.message : error.message)
    : '';
  const groupMatch = error instanceof ApiError
    ? classifyKeyGroupError({
        httpStatus: error.status,
        code: error.code,
        message: upstreamMessage,
        model: 'elevenlabs/public-voices',
      })
    : undefined;
  let message;
  if (error.message === 'missing_key') {
    message = '请先配置音频 Skill 使用的 AIhub API Key，再重新载入音色库。';
  } else if (error instanceof VoiceCatalogueError && error.code === 'catalogue_changed') {
    message = '下载期间音色目录发生变化，已有缓存保留；请点击“重新下载”从头获取完整目录。';
  } else if (error instanceof VoiceCatalogueError) {
    message = '音色目录分页响应不完整或进度异常，已有缓存保留；请稍后重新下载。';
  } else if (groupMatch) {
    // Only deterministic Chinese guidance with key location and console-masked key reaches the browser;
    // never forward raw upstream error bodies or plaintext keys.
    const safeGroup = groupMatch.group && /^[A-Za-z0-9._-]{1,64}$/.test(groupMatch.group) ? groupMatch.group : undefined;
    const guidance = formatKeyGroupGuidance(
      {kind: groupMatch.kind, http_status: groupMatch.http_status, code: groupMatch.code, model: 'elevenlabs/public-voices', ...(safeGroup ? {group: safeGroup} : {})},
      {keySource, maskedKey},
    );
    message = redact(`${guidance.reason}${guidance.advice} 仍可手填音色 ID，已有设置与收藏保留。`, rawKey ? [rawKey] : []);
  } else if (status === 401 || status === 403) {
    message = '音色库鉴权失败，请检查音频 Skill 使用的 AIhub API Key。';
  } else if (status === 429) {
    message = '音色库暂时限流，请稍后重试。';
  } else {
    message = '音色库暂时无法读取，请稍后重试；仍可手填音色 ID，已有设置与收藏保留。';
  }
  process.stdout.write(JSON.stringify({error: error.message === 'configuration_changed' ? 'conflict' : 'voice_library',
    message: error.message === 'configuration_changed' ? '音色库账号已改变，请重新载入。' : message}));
  process.exitCode = 1;
}
