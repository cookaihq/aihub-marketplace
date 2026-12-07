import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setImmediate as immediate, setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AihubmaxClient, ApiError, PollBudgetExceededError } from '../src/apiClient.js';
import { loadPricingIndex, findIndexModel } from '../src/catalog.js';
import { collectRequestErrors } from '../src/diagnostics.js';
import { prepareFileUpload, UPLOAD_MAX_BYTES, verifiedReceipt } from '../src/fileUpload.js';
import { readMultipartUpload } from './fixture-transport.js';

async function withGateway(listener: RequestListener, run: (client: AihubmaxClient) => Promise<void>) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  try {
    await run(new AihubmaxClient({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'sk-test-secret' }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

function failure(status: number, retryAfter?: string): Response {
  return new Response(JSON.stringify({ error: { message: 'temporary failure' } }), {
    status,
    headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter },
  });
}

test('a file upload uses aihub-file-upload, preserves expires_at, and waits past 30s without sending twice', async () => {
  const source = 'test/transport.test.ts';
  const bytes = await readFile(source);
  let posts = 0;
  await withGateway(async (request, response) => {
    posts++;
    assert.equal(request.url, '/v3/task/submit');
    const received = await readMultipartUpload(request);
    assert.deepEqual(received.bytes, bytes);
    assert.equal(received.form.get('model'), 'aihub-file-upload');
    assert.equal(received.form.get('file_name'), '原始 文件.ts');
    assert.equal(received.form.get('auto_cleanup'), null);
    await delay(31_000);
    response.end(JSON.stringify({
      id: 'slow-file', filename: '原始 文件.ts', url: 'https://example.test/file',
      size: received.bytes.length, created: 1, expires_at: 86401,
    }));
  }, async client => {
    const receipt = await client.uploadFile(source, { fileName: '原始 文件.ts' });
    assert.equal(receipt.id, 'slow-file');
    assert.equal(receipt.expires_at, 86401);
    assert.equal(posts, 1);
  });
});

test('file upload validates file_name, receipt expires_at, and classifies /v3/task/submit upload errors as upload stage', async () => {
  const source = 'test/transport.test.ts';
  assert.equal(UPLOAD_MAX_BYTES, 50 * 1024 * 1024);
  for (const invalidName of ['', '.', '..', 'a/b.png', 'a\\b.png', 'bad\nname.png', 'x'.repeat(256)]) {
    await assert.rejects(prepareFileUpload(source, { fileName: invalidName }), /file_name must be a valid file name/);
  }
  assert.equal(verifiedReceipt({ id: 'f1', filename: 'a.bin', url: 'https://example.test/a', size: 10, created: 1, expires_at: 86401 }, 10)?.expires_at, 86401);
  assert.equal(verifiedReceipt({ id: 'f1', filename: 'a.bin', url: 'https://example.test/a', size: 10, created: 1, expires_at: -1 }, 10), undefined);
  assert.equal(verifiedReceipt({ id: 'f1', filename: 'a.bin', url: 'https://example.test/a', size: 10, created: 1, expires_at: 'bad' }, 10), undefined);
  await withGateway((request, response) => {
    assert.equal(request.url, '/v3/task/submit');
    request.resume();
    request.on('end', () => {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'bad_request', message: 'Uploaded file exceeds the 50 MB limit' } }));
    });
  }, async client => {
    const stages = await collectRequestErrors(async events => {
      await assert.rejects(client.uploadFile(source), (error: unknown) => error instanceof ApiError && error.status === 400);
      return events.map(event => event.stage);
    });
    assert.deepEqual(stages, ['upload']);
  });
});

test('query 5xx retries exactly three attempts on /v3/task/{id}', async () => {
  let hits = 0;
  await withGateway((request, response) => {
    assert.equal(request.url, '/v3/task/t1');
    assert.equal(request.headers.authorization, 'Bearer sk-test-secret');
    hits++;
    response.writeHead(502, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'unavailable' } }));
  }, async client => {
    await assert.rejects(client.getTask('t1'), (error: unknown) => error instanceof ApiError && error.status === 502);
    assert.equal(hits, 3);
  });
});

test('paid V3 submissions are not repeated after 5xx, 429, or a closed connection', async t => {
  for (const status of [502, 429, 'disconnect'] as const) {
    await t.test(String(status), async () => {
      let hits = 0;
      await withGateway((request, response) => {
        assert.equal(request.url, '/v3/task/submit');
        hits++;
        request.resume();
        request.on('end', () => {
          if (status === 'disconnect') response.destroy();
          else response.writeHead(status).end(JSON.stringify({ error: { message: 'not known' } }));
        });
      }, async client => {
        await assert.rejects(
          client.submitV3Task('gpt-image-2.6-flare', { prompt: 'x' }),
          (error: unknown) => error instanceof ApiError && error.ambiguous && !error.retryable,
        );
        assert.equal(hits, 1);
      });
    });
  }
});

test('authentication failure is terminal, including polling, and the key is redacted', async () => {
  let hits = 0;
  await withGateway((_request, response) => {
    hits++;
    response.writeHead(401).end(JSON.stringify({ error: { message: `${'x'.repeat(395)}sk-test-secret` } }));
  }, async client => {
    await assert.rejects(client.pollTask('paid-task', 20), (error: unknown) => {
      assert(error instanceof ApiError);
      assert.equal(error.status, 401);
      assert.equal(error.ambiguous, false);
      assert(!error.message.includes('sk-test-secret'));
      assert(!error.message.includes('sk-te'));
      return true;
    });
    assert.equal(hits, 1);
  });
});

test('generic access and payment responses preserve service detail without inventing Key authorization or balance facts', async () => {
  for (const status of [402, 403]) {
    let requests = 0;
    await withGateway((_req, res) => {
      requests++;
      res.writeHead(status).end(JSON.stringify({ error: { message: 'Service-specific restriction', code: 'fixture_restriction' } }));
    }, async client => {
      await assert.rejects(client.listLiveModels(), (error: unknown) => {
        assert(error instanceof ApiError);
        assert.equal(error.status, status);
        assert.equal(error.code, 'fixture_restriction');
        assert.equal(error.details?.message, 'Service-specific restriction');
        assert.match(error.message, /Service-specific restriction/);
        assert.doesNotMatch(error.message, /当前 API Key 无权|余额不足/);
        assert.equal(error.ambiguous, false);
        assert.equal(error.retryable, false);
        return true;
      });
      assert.equal(requests, 1);
    });
  }
});

test('successful HTTP with an unusable V3 submission response preserves ambiguity', async t => {
  for (const body of ['<html>portal</html>', '', '{}', '{"status":"UNKNOWN"}']) {
    await t.test(body || 'empty', async () => {
      let hits = 0;
      await withGateway((_request, response) => {
        hits++;
        response.end(body);
      }, async client => {
        await assert.rejects(
          client.submitV3Task('gpt-image-2.6-flare', { prompt: 'x' }),
          (error: unknown) => error instanceof ApiError && error.ambiguous && error.code === 'invalid_response',
        );
        assert.equal(hits, 1);
      });
    });
  }
});

test('Retry-After is honored beyond 60 seconds and invalid values use a one-second fallback', async t => {
  for (const [header, delayMs] of [['90', 90_000], ['Infinity', 1_000], ['NaN', 1_000], ['0', 0]] as const) {
    await t.test(header, async subtest => {
      let hits = 0;
      const logs: unknown[][] = [];
      subtest.mock.method(console, 'error', (...args: unknown[]) => logs.push(args));
      subtest.mock.method(globalThis, 'fetch', async () => {
        hits++;
        return hits === 1 ? failure(429, header) : new Response('{"data":[]}');
      });
      subtest.mock.timers.enable({ apis: ['setTimeout'] });
      const client = new AihubmaxClient({ baseUrl: 'https://fixture.invalid', apiKey: 'sk-test-secret' });
      const pending = client.listLiveModels();
      await immediate();
      assert.equal(hits, 1);
      if (delayMs > 0) {
        subtest.mock.timers.tick(delayMs - 1);
        await immediate();
        assert.equal(hits, 1);
        subtest.mock.timers.tick(1);
      } else {
        subtest.mock.timers.tick(0);
      }
      assert.equal((await pending).size, 0);
      assert.equal(hits, 2);
      const retryLogs = logs.filter(args => String(args[0]).startsWith('[aihub] '));
      assert.equal(retryLogs.length, 1);
      assert(String(retryLogs[0]?.[0]).includes(`${delayMs / 1000}s`));
    });
  }
});

test('deadline prevents an early retry when Retry-After exceeds the remaining budget', async () => {
  let hits = 0;
  await withGateway((_request, response) => {
    hits++;
    response.writeHead(429, { 'Retry-After': '3600' }).end('{}');
  }, async client => {
    const started = Date.now();
    await assert.rejects(client.getTask('t1', { deadline: started + 200 }), ApiError);
    assert.equal(hits, 1);
    assert(Date.now() - started < 800);
    await assert.rejects(client.getTask('t1'), ApiError);
    assert.equal(hits, 2);
  });
});

test('/e/v1 paths are actively rejected and V3 / native / pricing paths pass untouched', async () => {
  const paths: string[] = [];
  await withGateway((request, response) => {
    paths.push(request.url!);
    response.end('{}');
  }, async client => {
    await assert.rejects(client.request('GET', '/e/v1/tasks/old'), (err: unknown) => err instanceof ApiError && err.code === 'legacy_ev1_retired');
    for (const path of ['/v3/task/t1', '/v1/models', '/v1beta/models/native:generateContent', '/api/pricing']) {
      await client.request('GET', path);
    }
  });
  assert.deepEqual(paths, ['/v3/task/t1', '/v1/models', '/v1beta/models/native:generateContent', '/api/pricing']);
});

test('fetchTasks batches up to 50 IDs via POST /v3/task/fetch', async () => {
  const batches: string[][] = [];
  await withGateway(async (request, response) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v3/task/fetch');
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as { ids: string[] };
    batches.push(body.ids);
    response.end(JSON.stringify({ tasks: body.ids.map(id => ({ task_id: id, status: 'SUCCESS' })) }));
  }, async client => {
    const ids = Array.from({ length: 65 }, (_, i) => `t-${i}`);
    const tasks = await client.fetchTasks(ids);
    assert.equal(tasks.length, 65);
    assert.deepEqual(batches.map(b => b.length), [50, 15]);
  });
});

test('polling has a strict wall-clock budget and retains the latest V3 task', async () => {
  let hits = 0;
  await withGateway((_request, response) => {
    hits++;
    response.end('{"task_id":"paid-task","status":"IN_PROGRESS","progress":30}');
  }, async client => {
    const started = Date.now();
    await assert.rejects(client.pollTask('paid-task', 0.15), (error: unknown) => {
      assert(error instanceof PollBudgetExceededError);
      assert.equal(error.code, 'poll_budget_exhausted');
      assert.equal(error.taskId, 'paid-task');
      assert.equal(error.lastTask?.progress, 30);
      return true;
    });
    const elapsed = Date.now() - started;
    assert(elapsed >= 140 && elapsed < 800, `elapsed ${elapsed}ms`);
    assert.equal(hits, 1);
  });
});

test('a stalled query cannot exceed the polling deadline', async () => {
  let hits = 0;
  await withGateway(() => { hits++; }, async client => {
    const started = Date.now();
    await assert.rejects(client.pollTask('paid-task', 0.1), PollBudgetExceededError);
    assert(Date.now() - started < 800);
    assert.equal(hits, 1);
  });
});

test('only proven pre-send failures can retry a non-idempotent V3 POST', async t => {
  for (const [cause, expectedHits, ambiguous] of [
    [Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), 2, false],
    [Object.assign(new Error('connect timed out'), { code: 'ETIMEDOUT', syscall: 'connect' }), 1, true],
    [new TypeError('fetch failed'), 1, true],
  ] as const) {
    await t.test(cause.message, async subtest => {
      let hits = 0;
      subtest.mock.method(console, 'error', () => undefined);
      subtest.mock.method(globalThis, 'fetch', async () => {
        hits++;
        if (hits === 1) throw new TypeError('fetch failed', { cause });
        return new Response('{"task_id":"t1","status":"SUBMITTED"}');
      });
      subtest.mock.timers.enable({ apis: ['setTimeout'] });
      const client = new AihubmaxClient({ baseUrl: 'https://fixture.invalid', apiKey: 'sk-test-secret' });
      const result = client.submitV3Task('gpt-image-2.6-flare', { prompt: 'x' })
        .then(value => ({ value, error: undefined }), (error: unknown) => ({ value: undefined, error }));
      await immediate();
      if (expectedHits === 2) subtest.mock.timers.tick(1_000);
      const outcome = await result;
      assert.equal(hits, expectedHits);
      if (ambiguous) assert(outcome.error instanceof ApiError && outcome.error.ambiguous);
      else assert.equal(outcome.value?.task_id, 't1');
    });
  }
});

test('Route C bundled fallback index covers 100+ non-chat models with zero /e/v1 and workflow/pricingRules metadata', async () => {
  const loaded = await loadPricingIndex({ online: false });
  assert.ok(loaded.index.models.length >= 100);
  const suno = findIndexModel(loaded.index, 'suno/music');
  assert.ok(suno?.workflow?.role === 'entry');
  assert.ok(suno?.pricingRules?.mode === 'per_call');
  const lyria = findIndexModel(loaded.index, 'lyria-3-pro-preview');
  assert.equal(lyria?.protocol, 'gemini-native');
  assert.ok(!JSON.stringify(loaded.index).includes('/e/v1'));
});

test('a legacy or unrecognized receipt with an ID remains recoverable after exactly one submit', async () => {
  for (const [raw, expected] of [['NOT_START', 'SUBMITTED'], ['unknown', 'IN_PROGRESS'], ['', 'SUBMITTED'], ['future', 'SUBMITTED']]) {
    let hits = 0;
    await withGateway((_req, res) => {
      hits++;
      res.end(JSON.stringify({ task_id: 'accepted', model: '', status: raw }));
    }, async client => {
      const task = await client.submitV3Task('paraformer-v2', {});
      assert.deepEqual([task.task_id, task.model, task.status], ['accepted', 'paraformer-v2', expected]);
      assert.equal(hits, 1);
    });
  }
});

test('query and batch accept legacy statuses and identify incomplete or malformed batches', async () => {
  const item = (id: string, status: string) => ({ task_id: id, status });
  const first = item('a', 'NOT_START'), second = item('b', 'UNKNOWN');
  let rows = [second, first];
  await withGateway((req, res) => {
    res.end(JSON.stringify(req.method === 'GET' ? second : { tasks: rows }));
  }, async client => {
    assert.equal((await client.getTask('b')).status, 'IN_PROGRESS');
    assert.deepEqual((await client.fetchTasks(['a', 'b'])).map(t => t.status), ['IN_PROGRESS', 'SUBMITTED']);
    for (rows of [[first], [first, first], [first, item('x', 'SUCCESS')], [first, item('b', 'future')], [first, second, first]]) {
      await assert.rejects(client.fetchTasks(['a', 'b']), (e: unknown) => e instanceof ApiError && e.code === 'invalid_response');
    }
  });
});
