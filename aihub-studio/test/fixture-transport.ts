import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';

export async function readMultipartUpload(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  assert.equal(Number(req.headers['content-length']), bytes.length);
  const form = await new Response(Uint8Array.from(bytes), { headers: { 'Content-Type': req.headers['content-type']! } }).formData();
  const file = form.get('file');
  assert.ok(file && typeof file !== 'string');
  return { form, filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) };
}

/** Route the real CLI's fixed service requests to an offline fixture server. */
export function fixtureTransport(base: string): NodeJS.ProcessEnv {
  const preload = new URL('./fixtures/local-service.mjs', import.meta.url).href;
  return {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`.trim(),
    AIHUB_TEST_ORIGIN: base,
  };
}
