import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { LoadedConfig } from './config.js';
import { measureLocalMedia, type MediaMeasurements } from './download.js';
import { readRun, type RunRecord } from './runs.js';
import { assertOutsideInstallation, type SavedFile } from './state.js';

export type CheckVerdict = 'matched' | 'mismatched' | 'inconclusive';
export type DeliveryCheckStatus = CheckVerdict | 'unavailable';

export interface CheckedArtifact extends SavedFile {
  id: string;
  sha256: string;
  measurements?: MediaMeasurements;
  issue?: string;
}

export interface ProgramCheck {
  id: string;
  artifact_id?: string;
  verdict: CheckVerdict;
  expected: unknown;
  actual?: unknown;
}

export interface DeliveryCheckResult {
  schema_version: 1;
  status: DeliveryCheckStatus;
  artifacts: CheckedArtifact[];
  checks: ProgramCheck[];
  reason?: string;
}

async function fileHash(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes as Buffer);
  return digest.digest('hex');
}

async function inspectArtifact(file: SavedFile, index: number): Promise<CheckedArtifact> {
  const artifact: CheckedArtifact = { ...file, id: `artifact-${index + 1}`, sha256: '' };
  assertOutsideInstallation(file.path);
  try {
    const info = await stat(file.path);
    if (!info.isFile() || info.size !== file.bytes || !info.size) throw new Error();
    artifact.sha256 = await fileHash(file.path);
    if (/^(image|video|audio)\//.test(file.mime_type) && file.mime_type !== 'image/svg+xml') artifact.measurements = await measureLocalMedia(file.path);
  } catch {
    artifact.issue = 'Artifact is missing, changed, unreadable, or cannot be measured.';
  }
  return artifact;
}

const MEDIA_MIME = /^(image|video|audio)\//;

function audioFormatExpected(raw: string): { expected: string; allowed: string[] } | undefined {
  const fmt = raw.trim().toLowerCase();
  if (!fmt || fmt === 'auto') return undefined;
  if (fmt === 'mp3' || fmt.startsWith('mp3_')) return { expected: 'audio/mpeg', allowed: ['audio/mpeg', 'audio/mp3'] };
  if (fmt === 'opus' || fmt.startsWith('opus_') || fmt === 'ogg') return { expected: 'audio/ogg', allowed: ['audio/ogg', 'audio/opus'] };
  if (fmt === 'wav' || fmt.startsWith('wav_') || fmt.startsWith('pcm_') || fmt.startsWith('ulaw_') || fmt.startsWith('alaw_')) {
    return { expected: 'audio/wav', allowed: ['audio/wav', 'audio/x-wav'] };
  }
  if (fmt === 'flac') return { expected: 'audio/flac', allowed: ['audio/flac'] };
  if (fmt === 'aac') return { expected: 'audio/aac', allowed: ['audio/aac', 'audio/mp4'] };
  if (fmt === 'm4a' || fmt === 'mp4') return { expected: 'audio/mp4', allowed: ['audio/mp4'] };
  return { expected: `audio/${fmt}`, allowed: [`audio/${fmt}`] };
}

function videoFormatExpected(raw: string): { expected: string; allowed: string[] } | undefined {
  const fmt = raw.trim().toLowerCase();
  if (!fmt || fmt === 'auto') return undefined;
  if (fmt === 'mp4') return { expected: 'video/mp4', allowed: ['video/mp4'] };
  if (fmt === 'mov') return { expected: 'video/quicktime', allowed: ['video/quicktime', 'video/mp4'] };
  if (fmt === 'webm') return { expected: 'video/webm', allowed: ['video/webm'] };
  if (fmt === 'mkv') return { expected: 'video/x-matroska', allowed: ['video/x-matroska'] };
  if (fmt === 'avi') return { expected: 'video/x-msvideo', allowed: ['video/x-msvideo'] };
  return { expected: `video/${fmt}`, allowed: [`video/${fmt}`] };
}

export function programChecks(run: RunRecord, artifacts: CheckedArtifact[]): ProgramCheck[] {
  const r = run.plan.request.requirements ?? {};
  const operation = typeof run.plan.request.operation === 'string' ? run.plan.request.operation : '';
  const isMusic = run.skill === 'aihub-music' || operation.startsWith('music-');
  const checks: ProgramCheck[] = [];
  const add = (id: string, expected: unknown, actual: unknown, pass: boolean | undefined, artifact?: CheckedArtifact) =>
    checks.push({
      id,
      ...(artifact ? { artifact_id: artifact.id } : {}),
      expected,
      ...(actual !== undefined ? { actual } : {}),
      verdict: pass === undefined ? 'inconclusive' : pass ? 'matched' : 'mismatched',
    });
  const mediaArtifacts = artifacts.filter(a => MEDIA_MIME.test(a.mime_type));
  const counted = mediaArtifacts.length > 0 ? mediaArtifacts : artifacts;
  if (typeof r.num_outputs === 'number') add('output-count', r.num_outputs, counted.length, r.num_outputs === counted.length);
  for (const a of artifacts) {
    add('readable-artifact', true, !a.issue, a.issue ? undefined : true, a);
    if (!MEDIA_MIME.test(a.mime_type)) continue;
    const isImage = a.mime_type.startsWith('image/');
    const isVideo = a.mime_type.startsWith('video/');
    const isAudio = a.mime_type.startsWith('audio/');
    const m = a.measurements;
    if (typeof r.duration === 'number' && r.duration > 0 && !isMusic && (isVideo || isAudio)) {
      const tolerance = Math.max(0.25, r.duration * 0.03);
      add('duration-seconds', r.duration, m?.duration_seconds,
        m?.duration_seconds === undefined ? undefined : Math.abs(m.duration_seconds - r.duration) <= tolerance, a);
    }
    if ((isImage || isVideo) && typeof r.resolution === 'string') {
      const pixel = /^(\d+)x(\d+)$/i.exec(r.resolution);
      const shortSide = /^(480|720|1080)p$/.exec(r.resolution);
      if (pixel) {
        add('pixel-dimensions', r.resolution, m ? `${m.width}x${m.height}` : undefined,
          m?.width && m.height ? m.width === Number(pixel[1]) && m.height === Number(pixel[2]) : undefined, a);
      } else if (shortSide) {
        add('short-side-pixels', Number(shortSide[1]), m?.width && m.height ? Math.min(m.width, m.height) : undefined,
          m?.width && m.height ? Math.min(m.width, m.height) === Number(shortSide[1]) : undefined, a);
      }
    }
    if ((isImage || isVideo) && typeof r.aspect_ratio === 'string' && /^\d+:\d+$/.test(r.aspect_ratio)) {
      const [w, h] = r.aspect_ratio.split(':').map(Number);
      add('aspect-ratio', r.aspect_ratio, m?.width && m.height ? `${m.width}:${m.height}` : undefined,
        m?.width && m.height ? Math.abs(m.width / m.height - w! / h!) < 0.01 : undefined, a);
    }
    if (typeof r.output_format === 'string') {
      const rawFmt = r.output_format.trim().toLowerCase();
      if (rawFmt && rawFmt !== 'auto') {
        if (isImage) {
          const expected = rawFmt === 'jpg' ? 'jpeg' : rawFmt === 'svg' ? 'svg+xml' : rawFmt;
          add('image-format', `image/${expected}`, a.mime_type, a.mime_type === `image/${expected}`, a);
        } else if (isVideo) {
          const fmt = videoFormatExpected(rawFmt);
          if (fmt) add('video-format', fmt.expected, a.mime_type, fmt.allowed.includes(a.mime_type), a);
        } else if (isAudio) {
          const fmt = audioFormatExpected(rawFmt);
          if (fmt) add('audio-format', fmt.expected, a.mime_type, fmt.allowed.includes(a.mime_type), a);
        }
      }
    }
    if (isVideo && r.generate_audio === true) add('audio-track', true, m?.has_audio, m?.has_audio, a);
  }
  return checks;
}

/** Deterministic local check for delivered run files. Never invokes remote APIs or regenerates media. */
export async function checkDeliveredRun(cfg: LoadedConfig, sourceInput: string): Promise<DeliveryCheckResult> {
  const source = resolve(sourceInput);
  const run = await readRun(cfg, source);
  const files = run.attempts.at(-1)?.result?.files as SavedFile[] | undefined;
  if (run.status !== 'delivered' || !files?.length) {
    return { schema_version: 1, status: 'unavailable', artifacts: [], checks: [], reason: '未找到已交付的结果文件。' };
  }
  const artifacts: CheckedArtifact[] = [];
  for (const [i, file] of files.entries()) artifacts.push(await inspectArtifact(file, i));
  const checks = programChecks(run, artifacts);
  if (artifacts.some(a => a.issue || !a.sha256)) {
    return { schema_version: 1, status: 'unavailable', artifacts, checks, reason: '部分结果文件缺失、已变更或无法本地测量。' };
  }
  if (checks.some(c => c.verdict === 'mismatched')) {
    return { schema_version: 1, status: 'mismatched', artifacts, checks, reason: '程序测出实际产物与部分硬性输出条件不符。' };
  }
  if (checks.some(c => c.verdict === 'inconclusive')) {
    return { schema_version: 1, status: 'inconclusive', artifacts, checks, reason: '部分硬性输出条件无法通过本地媒体探测确定。' };
  }
  return { schema_version: 1, status: 'matched', artifacts, checks };
}
