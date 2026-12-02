import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { AihubmaxClient, ApiError, PollBudgetExceededError } from "../src/apiClient.js";
import { loadCatalog, resolveEntry } from "../src/catalog.js";
import { collectRequestErrors } from "../src/diagnostics.js";
import { prepareFileUpload, UPLOAD_MAX_BYTES, verifiedReceipt } from "../src/fileUpload.js";
import { readMultipartUpload } from "./fixture-transport.js";

async function withGateway(listener: RequestListener, run: (client: AihubmaxClient) => Promise<void>) {
  const server = createServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    await run(new AihubmaxClient({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "sk-test-secret" }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function failure(status: number, retryAfter?: string): Response {
  return new Response(JSON.stringify({ error: { message: "temporary failure" } }), {
    status, headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter },
  });
}

test('a file upload uses aihub-file-upload, preserves expires_at, and waits past the normal 30 second timeout without sending twice', async () => {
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
    response.end(JSON.stringify({ id: 'slow-file', filename: '原始 文件.ts', url: 'https://example.test/file',
      size: received.bytes.length, created: 1, expires_at: 86401 }));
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

test("query 5xx retries exactly three attempts", async () => {
  let hits = 0;
  await withGateway((request, response) => {
    assert.equal(request.headers.authorization, "Bearer sk-test-secret");
    hits++;
    response.writeHead(502, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "unavailable" } }));
  }, async (client) => {
    await assert.rejects(client.getTask("t1"), (error: unknown) => error instanceof ApiError && error.status === 502);
    assert.equal(hits, 3);
  });
});

test("paid submissions are not repeated after 5xx, 429, or a closed connection", async (t) => {
  for (const status of [502, 429, "disconnect"] as const) {
    await t.test(String(status), async () => {
      let hits = 0;
      await withGateway((request, response) => {
        hits++;
        request.resume();
        request.on("end", () => {
          if (status === "disconnect") response.destroy();
          else response.writeHead(status).end(JSON.stringify({ error: { message: "not known" } }));
        });
      }, async (client) => {
        await assert.rejects(client.submitGeneration("/e/v1/images/generations", { model: "fixture", prompt: "x" }),
          (error: unknown) => error instanceof ApiError && error.ambiguous && !error.retryable);
        assert.equal(hits, 1);
      });
    });
  }
});

test("authentication failure is terminal, including polling, and the key is redacted", async () => {
  let hits = 0;
  await withGateway((_request, response) => {
    hits++;
    response.writeHead(401).end(JSON.stringify({ error: { message: `${"x".repeat(395)}sk-test-secret` } }));
  }, async (client) => {
    await assert.rejects(client.pollTask("paid-task", 20), (error: unknown) => {
      assert(error instanceof ApiError);
      assert.equal(error.status, 401);
      assert.equal(error.ambiguous, false);
      assert(!error.message.includes("sk-test-secret"));
      assert(!error.message.includes("sk-te"), "truncation must not expose a key fragment");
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
      await assert.rejects(client.listLlmModels(), (error: unknown) => {
        assert(error instanceof ApiError); assert.equal(error.status, status);
        assert.equal(error.code, 'fixture_restriction');
        assert.equal(error.details?.message, 'Service-specific restriction');
        assert.match(error.message, /Service-specific restriction/);
        assert.doesNotMatch(error.message, /当前 API Key 无权|余额不足/);
        assert.equal(error.ambiguous, false); assert.equal(error.retryable, false);
        return true;
      });
      assert.equal(requests, 1);
    });
  }
});

test("successful HTTP with an unusable submission response preserves ambiguity", async (t) => {
  for (const body of ["<html>portal</html>", "", "{}", '{"id":"t1","status":"unknown"}']) {
    await t.test(body || "empty", async () => {
      let hits = 0;
      await withGateway((_request, response) => {
        hits++;
        response.end(body);
      }, async (client) => {
        await assert.rejects(client.submitGeneration("/e/v1/images/generations", { model: "fixture" }),
          (error: unknown) => error instanceof ApiError && error.ambiguous && error.code === "invalid_response");
        assert.equal(hits, 1);
      });
    });
  }
});

test("Retry-After is honored beyond 60 seconds and invalid values use a one-second fallback", async (t) => {
  for (const [header, delay] of [["90", 90_000], ["Infinity", 1_000], ["NaN", 1_000], ["0", 0]] as const) {
    await t.test(header, async (subtest) => {
      let hits = 0;
      const logs: unknown[][] = [];
      subtest.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
      subtest.mock.method(globalThis, "fetch", async () => {
        hits++;
        return hits === 1 ? failure(429, header) : new Response('{"data":[]}');
      });
      subtest.mock.timers.enable({ apis: ["setTimeout"] });
      const client = new AihubmaxClient({ baseUrl: "https://fixture.invalid", apiKey: "sk-test-secret" });
      const pending = client.listLiveModels();
      await immediate();
      assert.equal(hits, 1);
      if (delay > 0) {
        subtest.mock.timers.tick(delay - 1);
        await immediate();
        assert.equal(hits, 1);
        subtest.mock.timers.tick(1);
      } else {
        subtest.mock.timers.tick(0);
      }
      assert.equal((await pending).size, 0);
      assert.equal(hits, 2);
      // Node's first MockTimers activation also writes an ExperimentalWarning
      // through console.error. Count application retry diagnostics separately.
      const retryLogs = logs.filter((args) => String(args[0]).startsWith("[aihub] "));
      assert.equal(retryLogs.length, 1);
      assert(String(retryLogs[0]?.[0]).includes(`${delay / 1000}s`));
    });
  }
});

test("deadline prevents an early retry when Retry-After exceeds the remaining budget", async () => {
  let hits = 0;
  await withGateway((_request, response) => {
    hits++;
    response.writeHead(429, { "Retry-After": "3600" }).end('{}');
  }, async (client) => {
    const started = Date.now();
    await assert.rejects(client.getTask("t1", false, { deadline: started + 200 }), ApiError);
    assert.equal(hits, 1);
    assert(Date.now() - started < 800);
    await assert.rejects(client.getTask("t1"), ApiError);
    assert.equal(hits, 2, 'default request budget also rejects a delay that cannot be honored');
  });
});

test('legacy gateway paths translate once and native Gemini paths retain their contract', async () => {
  const paths: string[] = [];
  await withGateway((request, response) => {
    paths.push(request.url!); response.end('{}');
  }, async client => {
    for (const path of ['/v1/tasks/old', '/e/v1/tasks/current', '/v1/models', '/v1/models?key=value', '/v1beta/models/native:generateContent', '/api/pricing']) {
      await client.request('GET', path);
    }
  });
  assert.deepEqual(paths, ['/e/v1/tasks/old', '/e/v1/tasks/current', '/v1/models', '/v1/models?key=value', '/v1beta/models/native:generateContent', '/api/pricing']);
});

test('account models use the main API registry while LLM capabilities use the gateway registry', async () => {
  const paths: string[] = [];
  await withGateway((request, response) => {
    paths.push(request.url!);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: 'sync-3' }] }));
  }, async client => {
    assert.ok((await client.listLiveModels()).has('sync-3'));
    await client.listLlmModels();
  });
  assert.deepEqual(paths, ['/v1/models', '/e/v1/configs/llm_generations_models']);
});

test("polling has a strict wall-clock budget and retains the latest task", async () => {
  let hits = 0;
  await withGateway((_request, response) => {
    hits++;
    response.end('{"id":"paid-task","status":"processing","progress":30}');
  }, async (client) => {
    const started = Date.now();
    await assert.rejects(client.pollTask("paid-task", 0.15), (error: unknown) => {
      assert(error instanceof PollBudgetExceededError);
      assert.equal(error.code, "poll_budget_exhausted");
      assert.equal(error.taskId, "paid-task");
      assert.equal(error.lastTask?.progress, 30);
      return true;
    });
    const elapsed = Date.now() - started;
    assert(elapsed >= 140 && elapsed < 800, `elapsed ${elapsed}ms`);
    assert.equal(hits, 1, "must not query again after sleeping to the deadline");
  });
});

test("a stalled query cannot exceed the polling deadline", async () => {
  let hits = 0;
  await withGateway(() => { hits++; }, async (client) => {
    const started = Date.now();
    await assert.rejects(client.pollTask("paid-task", 0.1), PollBudgetExceededError);
    assert(Date.now() - started < 800);
    assert.equal(hits, 1);
  });
});

test("only proven pre-send failures can retry a non-idempotent POST", async (t) => {
  for (const [cause, expectedHits, ambiguous] of [
    [Object.assign(new Error("refused"), { code: "ECONNREFUSED" }), 2, false],
    [Object.assign(new Error("connect timed out"), { code: "ETIMEDOUT", syscall: "connect" }), 1, true],
    [new TypeError("fetch failed"), 1, true],
  ] as const) {
    await t.test(cause.message, async (subtest) => {
      let hits = 0;
      subtest.mock.method(console, "error", () => undefined);
      subtest.mock.method(globalThis, "fetch", async () => {
        hits++;
        if (hits === 1) throw new TypeError("fetch failed", { cause });
        return new Response('{"id":"t1","status":"pending"}');
      });
      subtest.mock.timers.enable({ apis: ["setTimeout"] });
      const client = new AihubmaxClient({ baseUrl: "https://fixture.invalid", apiKey: "sk-test-secret" });
      const result = client.submitGeneration("/e/v1/images/generations", { model: "fixture" })
        .then((value) => ({ value, error: undefined }), (error: unknown) => ({ value: undefined, error }));
      await immediate();
      if (expectedHits === 2) subtest.mock.timers.tick(1_000);
      const outcome = await result;
      assert.equal(hits, expectedHits);
      if (ambiguous) assert(outcome.error instanceof ApiError && outcome.error.ambiguous);
      else assert.equal(outcome.value?.id, "t1");
    });
  }
});

test("catalog resolution keeps the live variant ID separate from its parameter family", () => {
  const catalog = loadCatalog();
  assert.equal(catalog.specBaseUrl, "https://docs.aihubmax.com/openapi/zh/");
  assert(!("sourceDir" in catalog));
  const resolved = resolveEntry("google/veo-3.1[fast]");
  assert.equal(resolved?.catalogModel, "veo-3.1");
  assert.equal(resolved?.match, "family");
  assert.equal(resolved?.entry.path, "/e/v1/videos/generations");
});
