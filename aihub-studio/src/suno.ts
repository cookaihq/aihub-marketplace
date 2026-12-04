/** Suno V3 action-chain helpers (all 34 suno/* models, replacing legacy suno-v6* hardcoding). */
export const SUNO_DEFAULT_MODEL = 'suno/music';
export const SUNO_DEFAULT_MV = 'chirp-v6';
export const SUNO_MAX_MODE_MVS = new Set(['chirp-v6', 'chirp-v6-wild', 'chirp-v6-mini']);

export type MusicScene = 'music-description' | 'music-lyrics' | 'music-instrumental';

const LEGACY_SUNO_MV: Record<string, string> = {
  'suno-v6': 'chirp-v6',
  'suno-v6-mini': 'chirp-v6-mini',
  'suno-v6-wild': 'chirp-v6-wild',
};

export function isSunoModel(model: string): boolean {
  return model.startsWith('suno/');
}

export function sunoMigration(model: string): string | undefined {
  const mv = LEGACY_SUNO_MV[model];
  if (!mv) return;
  return `旧版模型 ${model} 已在模型广场隐藏并随 /e/v1 退役，请改用 V3 模型 suno/music 并设置 input.mv="${mv}"（不会自动替换或重发旧请求）。`;
}

/** Validate V3 Suno constraints that complement dynamic apiSpec checks. */
export function validateSunoV3(model: string, params: Record<string, unknown>): void {
  const migration = sunoMigration(model);
  if (migration) throw new Error(migration);
  if (!isSunoModel(model)) throw new Error(`Unsupported Suno model: ${model}`);
  if (params.max_mode === true) {
    const mv = typeof params.mv === 'string' ? params.mv : SUNO_DEFAULT_MV;
    if (!SUNO_MAX_MODE_MVS.has(mv)) {
      throw new Error('开启 max_mode 时 mv 仅支持 chirp-v6、chirp-v6-wild 或 chirp-v6-mini。');
    }
  }
  if (model === 'suno/music') {
    if (params.instrumental === true) {
      if ((typeof params.prompt !== 'string' || !params.prompt.trim()) && (typeof params.tags !== 'string' || !params.tags.trim())) {
        throw new Error('suno/music 纯音乐模式需至少提供 prompt 或 tags 风格描述。');
      }
    } else if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
      throw new Error('suno/music 需要非空 prompt（灵感描述或歌词内容）。');
    }
  }
}

/** Normalize V3 Suno music parameters without injecting unrequested overrides. */
export function sunoParameters(model: string, params: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...params };
  if (model === 'suno/music' && next.mv === undefined) {
    next.mv = SUNO_DEFAULT_MV;
  }
  if (next.vocal_gender === 'Male') next.vocal_gender = 'm';
  if (next.vocal_gender === 'Female') next.vocal_gender = 'f';
  validateSunoV3(model, next);
  return next;
}

/** Map high-level music scenes onto V3 `suno/music` `input` fields. */
export function sunoSceneParameters(
  scene: MusicScene,
  prompt: string | undefined,
  requirements: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...requirements };
  if (out.mv === undefined) out.mv = SUNO_DEFAULT_MV;
  if (scene === 'music-instrumental') {
    if (Object.hasOwn(out, 'instrumental') && out.instrumental !== true) {
      throw new Error('instrumental=false conflicts with music-instrumental.');
    }
    out.instrumental = true;
    if (prompt && !out.tags && !out.prompt) {
      out.tags = prompt;
      out.prompt = prompt;
    } else if (prompt && !out.prompt) {
      out.prompt = prompt;
    }
  } else {
    if (Object.hasOwn(out, 'instrumental') && out.instrumental === true) {
      throw new Error(`instrumental=true conflicts with ${scene}; use music-instrumental.`);
    }
    out.instrumental = false;
    if (prompt) {
      out.prompt = prompt;
    }
  }
  // Map legacy `style` alias cleanly to V3 `tags` when user passes requirements.style
  if (typeof out.style === 'string' && out.tags === undefined) {
    out.tags = out.style;
    delete out.style;
  }
  // Map legacy `lyrics` alias to `prompt` in custom/lyrics scene
  if (typeof out.lyrics === 'string' && !out.prompt) {
    out.prompt = out.lyrics;
  }
  delete out.lyrics;
  delete out.mode;
  delete out.is_instrumental;
  return sunoParameters(SUNO_DEFAULT_MODEL, out);
}
