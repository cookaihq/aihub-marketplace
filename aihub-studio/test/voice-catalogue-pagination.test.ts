import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/apiClient.js';
import { loadVoiceLibrary, VoiceCatalogueError } from '../src/voiceLibrary.js';

const options = { cwd: process.cwd(), useGlobalConfig: false, env: { AIHUB_API_KEY: 'fixture-key' } };
const voice = (index: number) => ({
  voice_id: `voice-${index}`,
  name: `Voice ${index}`,
  languages: ['en', 'zh'],
  category: ['narration'],
  preview_url: 'https://storage.googleapis.com/sample.mp3',
  description: 'Complete description '.repeat(250),
  provider_metadata: { index, values: [false, 0, null] },
});

function pageEnvelope(rows: unknown[], total: number, offset: number, limit = 500, overrides: Record<string, unknown> = {}) {
  const hasMore = offset + rows.length < total;
  return {
    task_id: `voices-${offset}`,
    status: 'SUCCESS',
    data: {
      voices: rows,
      total,
      limit,
      offset,
      has_more: hasMore,
      next_offset: hasMore ? offset + rows.length : null,
      ...overrides,
    },
  };
}

test('all V3 catalogue pages retain source order, long fields and complete nested metadata', async () => {
  const original = globalThis.fetch;
  const raw = Array.from({ length: 1001 }, (_, index) => voice(index));
  // Even repeated IDs and fields matching UI aliases belong to the source data.
  raw[500]!.voice_id = raw[0]!.voice_id;
  Object.assign(raw[0]!, { voice_name: 'Upstream alias', language: 'upstream language', tag_list: ['upstream tag'] });
  const calls: Array<{ pathname: string; model: string; limit: number; offset: number }> = [];
  globalThis.fetch = async (url, init) => {
    const target = new URL(String(url));
    assert.equal(init?.method, 'POST');
    assert.equal(target.pathname, '/v3/task/submit');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer fixture-key');
    const body = JSON.parse(String(init?.body)) as { model: string; input: { limit: number; offset: number } };
    assert.equal(body.model, 'elevenlabs/public-voices');
    assert.equal(body.input.limit, 500);
    const offset = body.input.offset;
    calls.push({ pathname: target.pathname, model: body.model, limit: body.input.limit, offset });
    return new Response(JSON.stringify(pageEnvelope(raw.slice(offset, offset + 500), raw.length, offset)));
  };
  try {
    const result = await loadVoiceLibrary(options, 'elevenlabs');
    assert.equal(result.length, raw.length);
    assert.deepEqual(result.map(row => row.voice_id), raw.map(row => row.voice_id));
    for (const [index, row] of result.entries()) {
      assert.equal(row.voice_name, raw[index]!.name);
      assert.equal(row.description, raw[index]!.description);
      assert.deepEqual((row as unknown as Record<string, unknown>).provider_metadata, raw[index]!.provider_metadata);
    }
    assert.deepEqual(calls.map(c => c.offset), [0, 500, 1000]);
  } finally { globalThis.fetch = original; }
});

test('empty and exactly full final pages stop cleanly on V3 pagination boundaries', async () => {
  const original = globalThis.fetch;
  try {
    for (const total of [0, 500, 1000]) {
      const offsets: number[] = [];
      globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { input: { offset: number } };
        const offset = body.input.offset;
        offsets.push(offset);
        const slice = Array.from({ length: Math.min(500, total - offset) }, (_, index) => voice(index + offset));
        return new Response(JSON.stringify(pageEnvelope(slice, total, offset)));
      };
      assert.equal((await loadVoiceLibrary(options, 'elevenlabs')).length, total);
      assert.deepEqual(offsets, total <= 500 ? [0] : [0, 500]);
    }
  } finally { globalThis.fetch = original; }
});

test('missing, malformed and inconsistent V3 pagination never yield a partial catalogue', async t => {
  const original = globalThis.fetch;
  const cases: Array<[string, Record<string, unknown>]> = [
    ['missing total', { total: undefined }],
    ['negative total', { total: -1 }],
    ['wrong limit', { limit: 501 }],
    ['zero limit', { limit: 0 }],
    ['wrong offset', { offset: 1 }],
    ['premature end', { has_more: false }],
    ['repeated offset', { has_more: true, next_offset: 0 }],
    ['skipped offset', { has_more: true, next_offset: 501 }],
    ['backward offset', { has_more: true, next_offset: -500 }],
    ['non-array voices', { voices: {} }],
    ['short page with has_more=false', { voices: [voice(0)], has_more: false }],
    ['oversized voices', { voices: Array.from({ length: 501 }, (_, index) => voice(index)) }],
  ];
  try {
    for (const [name, overrides] of cases) await t.test(name, async () => {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        const slice = Array.from({ length: 500 }, (_, index) => voice(index));
        return new Response(JSON.stringify(pageEnvelope(slice, 501, 0, 500, overrides)));
      };
      await assert.rejects(loadVoiceLibrary(options, 'elevenlabs'), error => error instanceof VoiceCatalogueError && error.code === 'invalid_pagination');
      assert.equal(calls, 1);
    });
  } finally { globalThis.fetch = original; }
});

test('a changed total aborts and a new download starts again at offset zero', async () => {
  const original = globalThis.fetch;
  const offsets: number[] = [];
  let changed = true;
  globalThis.fetch = async (_url, init) => {
    const offset = (JSON.parse(String(init?.body)) as { input: { offset: number } }).input.offset;
    offsets.push(offset);
    const total = changed && offset ? 502 : 501;
    const slice = Array.from({ length: Math.min(500, total - offset) }, (_, index) => voice(index + offset));
    return new Response(JSON.stringify(pageEnvelope(slice, total, offset)));
  };
  try {
    await assert.rejects(loadVoiceLibrary(options, 'elevenlabs'), error => error instanceof VoiceCatalogueError && error.code === 'catalogue_changed');
    changed = false;
    assert.equal((await loadVoiceLibrary(options, 'elevenlabs')).length, 501);
    assert.deepEqual(offsets, [0, 500, 0, 500]);
  } finally { globalThis.fetch = original; }
});

test('authentication, malformed JSON and transport failures on an intermediate page abort', async () => {
  const original = globalThis.fetch;
  try {
    for (const failure of ['authentication', 'json', 'transport']) {
      let calls = 0;
      globalThis.fetch = async () => {
        if (++calls === 1) {
          const slice = Array.from({ length: 500 }, (_, index) => voice(index));
          return new Response(JSON.stringify(pageEnvelope(slice, 501, 0)));
        }
        if (failure === 'transport') throw new Error('synthetic transport failure');
        return failure === 'json' ? new Response('{') : new Response('{}', { status: 401 });
      };
      await assert.rejects(loadVoiceLibrary(options, 'elevenlabs'), ApiError);
      assert.equal(calls, 2);
    }
  } finally { globalThis.fetch = original; }
});

test('all pages share a finite download deadline', async () => {
  const original = globalThis.fetch;
  const now = Date.now;
  let clock = 1_000;
  let calls = 0;
  Date.now = () => clock;
  globalThis.fetch = async () => {
    calls++;
    clock += 300_001;
    const slice = Array.from({ length: 500 }, (_, index) => voice(index));
    return new Response(JSON.stringify(pageEnvelope(slice, 501, 0)));
  };
  try {
    await assert.rejects(loadVoiceLibrary(options, 'elevenlabs'), error => error instanceof ApiError && error.code === 'deadline_exceeded');
    assert.equal(calls, 1);
  } finally { Date.now = now; globalThis.fetch = original; }
});
