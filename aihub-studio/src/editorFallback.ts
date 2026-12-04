/** CLI L2/L3 fallback: open target .env file in system text editor and always return absolute path + template. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { PLUGIN_NAME, resolveConfiguration } from './config.js';
import { runCaptured } from './capturedProcess.js';
import { createPrivateFile } from './privateFile.js';
import { assertOutsideInstallation } from './state.js';

export interface OpenEditorOptions {
  skill: string | null;
  target?: string;
  fields?: string[];
  cwd?: string;
  homeDirectory?: string;
  useGlobalConfig?: boolean;
  env?: NodeJS.ProcessEnv;
  spawnEditor?: (command: string, args: string[]) => Promise<{ ok: boolean; error?: string }>;
}

export interface OpenEditorResult {
  schema_version: 1;
  status: 'ok';
  target_path: string;
  created: boolean;
  editor_launched: boolean;
  editor_command: string;
  launch_error?: string;
  template: string;
  next_step: string;
}

const ALLOWED_FIELDS = new Set([
  'AIHUB_API_KEY',
  'AIHUB_ACCESS_TOKEN',
  'AIHUB_FEISHU_WEBHOOK_URL',
  'AIHUB_IMAGE_MODELS',
  'AIHUB_VIDEO_MODELS',
  'AIHUB_AUDIO_MODELS',
  'AIHUB_MUSIC_MODELS',
  'AIHUB_MODEL_FALLBACK_POLICY',
  'AIHUB_MODEL_MAX_ATTEMPTS',
]);

async function checkGitSafety(filePath: string): Promise<void> {
  const dir = dirname(filePath);
  if (!existsSync(dir)) return;
  try {
    const inside = await runCaptured('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { timeout: 5_000 });
    if (inside.stdout.trim() !== 'true') return;
  } catch {
    return; // Not inside a Git repository.
  }
  try {
    await runCaptured('git', ['-C', dir, 'ls-files', '--error-unmatch', '--', filePath], { timeout: 5_000 });
    throw new Error(`目标配置文件 ${filePath} 已被 Git 跟踪，拒绝作为密钥目标自动创建或打开；请改用未被跟踪且已忽略的 .env.local.${PLUGIN_NAME} 或全局配置 ~/.config/${PLUGIN_NAME}/.env。`);
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被 Git 跟踪')) throw error;
  }
}

function platformEditor(targetPath: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[]; display: string } {
  if (platform === 'win32') {
    return { command: 'notepad.exe', args: [targetPath], display: `notepad.exe "${targetPath}"` };
  }
  if (platform === 'darwin') {
    return { command: 'open', args: ['-t', targetPath], display: `open -t "${targetPath}"` };
  }
  return { command: 'xdg-open', args: [targetPath], display: `xdg-open "${targetPath}"` };
}

async function defaultSpawnEditor(command: string, args: string[]): Promise<{ ok: boolean; error?: string }> {
  return new Promise(resolveLaunch => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      let settled = false;
      child.once('error', err => {
        if (!settled) { settled = true; resolveLaunch({ ok: false, error: err.message }); }
      });
      child.once('spawn', () => {
        child.unref();
        if (!settled) { settled = true; resolveLaunch({ ok: true }); }
      });
    } catch (error) {
      resolveLaunch({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

export function buildEnvTemplate(fields: string[], targetPath: string): string {
  const placeholders: Record<string, string> = {
    AIHUB_API_KEY: 'sk-your-aihub-api-key',
    AIHUB_ACCESS_TOKEN: 'your-aihub-personal-access-token',
    AIHUB_FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/your-hook-token',
    AIHUB_IMAGE_MODELS: 'gpt-image-2.6-flare,gpt-image-2.6-sunburst',
    AIHUB_VIDEO_MODELS: 'seedance-2.5,minimax-h3',
    AIHUB_AUDIO_MODELS: 'eleven_v4/text-to-speech,paraformer-v2',
    AIHUB_MUSIC_MODELS: 'suno/music,music_v2_5/music',
    AIHUB_MODEL_FALLBACK_POLICY: 'auto',
    AIHUB_MODEL_MAX_ATTEMPTS: '3',
  };
  const lines = [
    `# 目标配置文件：${targetPath}`,
    ...fields.map(field => `${field}="${placeholders[field] ?? 'value'}"`),
  ];
  return lines.join('\n');
}

export async function openConfigEditor(options: OpenEditorOptions): Promise<OpenEditorResult> {
  const resolved = resolveConfiguration({
    skill: options.skill,
    useGlobalConfig: options.useGlobalConfig ?? true,
    cwd: options.cwd,
    homeDirectory: options.homeDirectory,
    env: options.env,
  });

  const targetArg = options.target?.trim() || 'global';
  let targetPath: string;
  if (targetArg === 'global') {
    if (!resolved.inspection.global_enabled) {
      throw new Error('已启用 --no-global-config，无法将 global 作为配置目标；请改用 --target project。');
    }
    targetPath = join(resolved.directories.global, '.env');
  } else if (targetArg === 'project') {
    targetPath = join(resolved.directories.project, `.env.local.${PLUGIN_NAME}`);
  } else {
    targetPath = resolve(options.cwd ?? process.cwd(), targetArg);
    const knownPaths = new Set(resolved.inspection.layers.map(layer => resolve(layer.path).toLowerCase()));
    if (!knownPaths.has(targetPath.toLowerCase())) {
      throw new Error(`路径 ${targetPath} 不在当前声明的配置层级中；请使用 --target global、--target project 或当前工作区/全局已知的 .env 文件路径。`);
    }
  }

  assertOutsideInstallation(targetPath);
  await checkGitSafety(targetPath);

  const rawFields = options.fields?.length
    ? options.fields.map(f => f.trim()).filter(Boolean)
    : options.skill === 'aihub-setting'
      ? ['AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL']
      : ['AIHUB_API_KEY'];
  for (const field of rawFields) {
    if (!ALLOWED_FIELDS.has(field)) throw new Error(`不支持的模板字段：${field}`);
  }

  let created = false;
  const info = await stat(targetPath).catch(() => null);
  if (info && !info.isFile()) {
    throw new Error(`目标路径 ${targetPath} 已存在且不是普通文件。`);
  }
  if (!info) {
    await mkdir(dirname(targetPath), { recursive: true });
    await createPrivateFile(targetPath);
    created = true;
  }

  const editor = platformEditor(targetPath);
  const launcher = options.spawnEditor ?? defaultSpawnEditor;
  const launch = await launcher(editor.command, editor.args);

  return {
    schema_version: 1,
    status: 'ok',
    target_path: targetPath,
    created,
    editor_launched: launch.ok,
    editor_command: editor.display,
    ...(launch.ok ? {} : { launch_error: launch.error ?? '无法启动系统文本编辑器' }),
    template: buildEnvTemplate(rawFields, targetPath),
    next_step: launch.ok
      ? `已在系统文本编辑器中打开 ${targetPath}。请粘贴填写配置并保存，然后回到对话发送「已手动保存配置，请检查」，由 config-check 回读核验。`
      : `请手动打开 ${targetPath}，按 template 格式写入配置并保存，然后回到对话发送「已手动保存配置，请检查」，由 config-check 回读核验。`,
  };
}
