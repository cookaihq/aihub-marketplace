import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { TaskResponse } from './apiClient.js';
import { credentialId, type LoadedConfig } from './config.js';
import { VOICE_DESIGN_MODEL } from './elevenlabs.js';
import type { Job, SavedFile } from './state.js';

export const SAVE_VOICE_ID_NOTICE = '生成的 `voice_id` 请自行妥善保存。平台不提供自定义音色找回功能，可直接使用该 voice_id 调用 ElevenLabs V3 语音或对话合成。';

export interface VoicePreview extends Record<string, unknown> {
  preview_index: number;
  url: string;
  generated_voice_id?: string;
}

export interface VoiceDesign extends Record<string, unknown> {
  design_task_id: string;
  text: string;
  previews: VoicePreview[];
}

export function voiceObject(task: TaskResponse): Record<string, unknown> {
  const data = task.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('V3 voice task data must be an object. Query the original task; do not submit another request.');
  }
  return data;
}

export function voiceDesign(task: TaskResponse): VoiceDesign {
  const data = voiceObject(task);
  const designTaskId = typeof data.design_task_id === 'string' && data.design_task_id.trim()
    ? data.design_task_id.trim()
    : task.task_id;
  if (typeof data.text !== 'string' || !data.text || !Array.isArray(data.previews) || !data.previews.length) {
    throw new Error('Design must return text and every preview; incomplete results cannot be selected.');
  }
  const previews: VoicePreview[] = [];
  const seenIds = new Set<string>();
  const seenIndices = new Set<number>();
  for (const [idx, rawItem] of data.previews.entries()) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new Error('Each Design preview must be an object.');
    }
    const item = rawItem as Record<string, unknown>;
    const previewIndex = typeof item.preview_index === 'number' && Number.isInteger(item.preview_index) && item.preview_index >= 0
      ? item.preview_index : idx;
    if (seenIndices.has(previewIndex)) throw new Error('Design preview_index values must be distinct.');
    seenIndices.add(previewIndex);
    const rawUrl = typeof item.audio_url === 'string' && item.audio_url.trim()
      ? item.audio_url.trim()
      : typeof item.url === 'string' && item.url.trim() ? item.url.trim() : '';
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw new Error('Each Design preview requires its downloadable audio_url.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Design preview URLs must use HTTP(S) without embedded credentials.');
    }
    const generatedId = typeof item.generated_voice_id === 'string' && item.generated_voice_id.trim()
      ? item.generated_voice_id.trim() : undefined;
    if (generatedId) {
      if (seenIds.has(generatedId)) throw new Error('Design preview IDs must be distinct.');
      seenIds.add(generatedId);
    }
    previews.push({
      ...item,
      preview_index: previewIndex,
      url: rawUrl,
      ...(generatedId ? { generated_voice_id: generatedId } : {}),
    });
  }
  return { ...data, design_task_id: designTaskId, text: data.text, previews };
}

export function createdVoice(task: TaskResponse): Record<string, unknown> & { voice_id: string } {
  const voice = voiceObject(task);
  if (typeof voice.voice_id !== 'string' || !voice.voice_id.trim()) {
    throw new Error('Create returned no voice_id. Keep the original task ID and query it; never invent an ID or repeat Create automatically.');
  }
  return voice as Record<string, unknown> & { voice_id: string };
}

export function previewOutput(design: VoiceDesign, files: SavedFile[]) {
  return {
    ...design,
    previews: design.previews.map((preview, index) => ({
      ...preview,
      candidate_number: index + 1,
      ...(files.find(file => file.url === preview.url) ? { file: files.find(file => file.url === preview.url)!.path } : {}),
    })),
  };
}

export interface VoiceSelection extends Record<string, unknown> {
  design_task_id: string;
  preview_index?: number;
  generated_voice_id?: string;
  auditioned_preview_indices?: number[];
  auditioned_generated_voice_ids?: string[];
  user_confirmation: string;
  voice_name: string;
  voice_description: string;
}

export function selectionParams(
  value: Record<string, unknown>,
  design: VoiceDesign,
  taskId: string,
): { selection: VoiceSelection; params: Record<string, unknown> } {
  const allowed = [
    'design_task_id', 'preview_index', 'generated_voice_id',
    'auditioned_preview_indices', 'auditioned_generated_voice_ids',
    'user_confirmation', 'voice_name', 'voice_description', 'labels',
  ];
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`selection.${key} is not supported.`);
  if (value.labels !== undefined) {
    if (!value.labels || typeof value.labels !== 'object' || Array.isArray(value.labels)
      || Object.values(value.labels as Record<string, unknown>).some(v => typeof v !== 'string')) {
      throw new Error('selection.labels must be a string-to-string object.');
    }
  }
  if (value.design_task_id !== design.design_task_id && value.design_task_id !== taskId) {
    throw new Error('Selection belongs to another Design task.');
  }
  if (typeof value.user_confirmation !== 'string' || !value.user_confirmation.trim()) {
    throw new Error('Explicit user selection is required after all candidate auditions; the Agent cannot choose automatically.');
  }
  if (typeof value.voice_name !== 'string' || !value.voice_name.trim()) throw new Error('voice_name is required.');
  if (typeof value.voice_description !== 'string' || [...value.voice_description.trim()].length < 20) {
    throw new Error('voice_description requires at least 20 characters.');
  }

  // Validate all candidates were auditioned (either by generated_voice_id or preview_index).
  const allIndices = design.previews.map(p => p.preview_index);
  const allGenIds = design.previews.map(p => p.generated_voice_id).filter((v): v is string => Boolean(v));
  const heardIds = value.auditioned_generated_voice_ids;
  const heardIdx = value.auditioned_preview_indices;
  const validByIds = Array.isArray(heardIds) && allGenIds.length === design.previews.length
    && heardIds.length === allGenIds.length && new Set(heardIds).size === allGenIds.length
    && allGenIds.every(id => heardIds.includes(id));
  const validByIdx = Array.isArray(heardIdx) && heardIdx.length === allIndices.length
    && new Set(heardIdx).size === allIndices.length && allIndices.every(i => heardIdx.includes(i));
  if (!validByIds && !validByIdx) {
    throw new Error('All Design candidates must be presented for audition before selection. Preserve every auditioned preview_index or generated_voice_id.');
  }

  const params: Record<string, unknown> = {
    voice_name: value.voice_name.trim(),
    voice_description: value.voice_description.trim(),
    ...(value.labels ? { labels: value.labels } : {}),
  };
  if (typeof value.generated_voice_id === 'string' && value.generated_voice_id.trim()) {
    if (!allGenIds.includes(value.generated_voice_id)) {
      throw new Error('Select exactly one generated_voice_id returned by this Design.');
    }
    params.generated_voice_id = value.generated_voice_id;
  } else if (typeof value.preview_index === 'number' && Number.isInteger(value.preview_index)) {
    if (!allIndices.includes(value.preview_index)) {
      throw new Error('Select a valid preview_index returned by this Design.');
    }
    params.parent_task_id = design.design_task_id;
    params.preview_index = value.preview_index;
  } else {
    throw new Error('Selection requires preview_index or generated_voice_id.');
  }
  return { selection: value as VoiceSelection, params };
}

/** Bind selection to the credential/task; first submission also requires every delivered preview. */
export async function designBinding(
  cfg: LoadedConfig,
  job: Job,
  requirePreviews = true,
): Promise<{ design: VoiceDesign; fingerprint: string; taskId: string }> {
  if (cfg.skill !== 'aihub-audio' || job.skill !== cfg.skill || job.model !== VOICE_DESIGN_MODEL || job.media !== 'audio' ||
    job.service_url !== cfg.baseUrl || job.credential_id !== credentialId(cfg.apiKey) ||
    job.submission.state !== 'known' || job.submission.task.status !== 'SUCCESS') {
    throw new Error('Use a completed Voice Design task record from this Skill, service and credential.');
  }
  const design = voiceDesign(job.submission.task);
  if (requirePreviews && job.failed.length) throw new Error('Download every Design preview first by resuming the original task.');
  const digest = createHash('sha256').update(JSON.stringify(job.submission.task));
  for (const preview of requirePreviews ? design.previews : []) {
    const file = job.files.find(f => f.url === preview.url);
    const exists = file ? await stat(file.path).then(s => s.isFile()).catch(() => false) : false;
    if (!file || !exists) throw new Error('Every Design preview must be locally available for audition. Resume the Design download.');
    const bytes = await readFile(file.path);
    if (!bytes.length || bytes.length !== file.bytes) throw new Error('A Design preview changed or is missing. Resume the Design download.');
  }
  return { design, fingerprint: digest.digest('hex'), taskId: job.submission.task.task_id };
}
