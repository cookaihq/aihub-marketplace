import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

export const STREAM_UPLOAD_ENDPOINT = '/e/v1/files/upload/stream';
export const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const UPLOAD_TIMEOUT_MS = 120_000;

export interface UploadReceipt {
  id: string;
  filename: string;
  url: string;
  size: number;
  created: number;
}

export function verifiedReceipt(value: unknown, size: number): UploadReceipt | undefined {
  if (!value || typeof value !== 'object') return;
  const file = value as Partial<UploadReceipt>;
  if (typeof file.id !== 'string' || !file.id.trim() || typeof file.filename !== 'string' || !file.filename.trim() ||
    typeof file.created !== 'number' || !Number.isSafeInteger(file.created) || file.created < 0 ||
    file.size !== size || typeof file.url !== 'string') return;
  try {
    const url = new URL(file.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    return { id: file.id, filename: file.filename, url: url.href, size, created: file.created };
  } catch {
    return undefined;
  }
}

// Node 18 supports streamed fetch request bodies. Native FormData requires a
// Blob, and a disk-backed Blob is unavailable on that supported runtime.
export class FileUploadBody {
  readonly headers: Record<string, string>;
  readonly evidence: Record<string, unknown>;
  private readonly prefix: Buffer;
  private readonly suffix: Buffer;

  constructor(private readonly path: string, readonly size: number, private readonly modifiedAt: number,
    fields: Record<string, string>) {
    const boundary = 'aihub-' + randomUUID();
    const filename = basename(path);
    const quotedName = filename.replace(/[\r\n"]/g, c => encodeURIComponent(c));
    const textParts = Object.entries(fields).map(([name, value]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
    this.prefix = Buffer.from(textParts.join('') +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${quotedName}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    this.suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
    this.headers = { 'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': String(this.prefix.length + size + this.suffix.length) };
    this.evidence = { ...fields, file: { filename, size } };
  }

  async *open(signal: AbortSignal) {
    yield this.prefix;
    let sent = 0;
    for await (const chunk of createReadStream(this.path, { end: this.size - 1, signal })) {
      sent += (chunk as Buffer).length;
      yield chunk as Buffer;
    }
    const current = await stat(this.path);
    if (sent !== this.size || current.size !== this.size || current.mtimeMs !== this.modifiedAt) {
      throw new Error('Local file changed during upload.');
    }
    yield this.suffix;
  }
}

export async function prepareFileUpload(path: string, options: { fileName?: string; autoCleanup?: boolean; expectedBytes?: number }) {
  const info = await stat(path);
  if (!info.isFile() || !info.size || info.size > UPLOAD_MAX_BYTES) {
    throw new Error('Local upload must be a nonempty file no larger than 20 MiB. Use an accessible URL for larger files.');
  }
  if (options.expectedBytes !== undefined && info.size !== options.expectedBytes) {
    throw new Error('Local file no longer matches the prepared fragment size.');
  }
  return new FileUploadBody(path, info.size, info.mtimeMs, {
    file_name: options.fileName || basename(path),
    ...(options.autoCleanup !== undefined ? { auto_cleanup: String(options.autoCleanup) } : {}),
  });
}
