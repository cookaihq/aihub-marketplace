import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, relative } from 'node:path';

const execute = promisify(execFile);
const cliUrl = new URL('../src/cli.js', import.meta.url).href;
const apiUrl = new URL('../src/apiClient.js', import.meta.url).href;
const configUrl = new URL('../src/config.js', import.meta.url).href;

/** Only the record commit fails; locks use the real filesystem in a temporary directory. */
async function persistenceFailure(mode: 'resume' | 'task' | 'generate') {
  const script = `
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { AihubmaxClient, PollBudgetExceededError } from ${JSON.stringify(apiUrl)};
import { credentialId } from ${JSON.stringify(configUrl)};
import { main } from ${JSON.stringify(cliUrl)};
const mode = ${JSON.stringify(mode)};
const directory = await fsp.mkdtemp(join(tmpdir(), 'aihub-persistence-test-'));
const record = join(directory, 'task.json');
const key = 'synthetic-persistence-test-key';
const task = { task_id: 'already-paid-task', id: 'already-paid-task', status: mode === 'resume' ? 'IN_PROGRESS' : 'SUCCESS', model: 'gpt-image-2.6-flare', data: { images: [] } };
const job = { schema_version: 1, local_id: 'fixture', skill: 'aihub-image', media: 'image', model: 'gpt-image-2.6-flare', protocol: 'v3-async-task',
  service_url: 'https://api.aihubmax.com', credential_id: credentialId(key), output_dir: join(directory, 'files'),
  submission: { state: 'known', task }, files: [], failed: [] };
if (mode === 'resume') await fsp.writeFile(record, JSON.stringify(job), { mode: 0o600 });
const originalRename = fsp.rename;
let saveAttempts = 0;
fsp.rename = async (from, to) => {
  if (basename(String(to)) === 'task.json') {
    saveAttempts++;
    const attempted = JSON.parse(await fsp.readFile(from, 'utf8'));
    if (attempted.submission?.state === 'known') throw Object.assign(new Error('simulated ENOSPC saving known task'), { code: 'ENOSPC' });
  }
  return originalRename(from, to);
};
syncBuiltinESMExports();
let posts = 0;
let queries = 0;
AihubmaxClient.prototype.submitV3Task = async () => { posts++; if (mode === 'generate') return task; throw new Error('Unexpected paid submission'); };
AihubmaxClient.prototype.listLiveModels = async () => new Map([['gpt-image-2.6-flare', { id: 'gpt-image-2.6-flare' }]]);
AihubmaxClient.prototype.getTask = async () => { queries++; return task; };
AihubmaxClient.prototype.pollTask = async () => { queries++; throw new PollBudgetExceededError(task.task_id, task); };
process.env.AIHUB_API_KEY = key;
const params = join(directory, 'generate.json');
if (mode === 'generate') await fsp.writeFile(params, JSON.stringify({ prompt: 'A minimal studio light study' }));
const args = mode === 'generate'
  ? ['generate', '--skill', 'aihub-image', '--media', 'image', '--model', 'gpt-image-2.6-flare', '--params-file', params, '--output-dir', directory, '--wait-seconds', '0']
  : mode === 'resume'
  ? ['resume', '--skill', 'aihub-image', '--record', record]
  : ['task', '--skill', 'aihub-image', '--task-id', task.task_id, '--media', 'image', '--output-dir', directory];
try {
  const code = await main([...args, '--no-global-config']);
  process.stderr.write('\\n' + JSON.stringify({ code, posts, queries, saveAttempts, directory, expectedRecord: record }) + '\\n');
} finally {
  await fsp.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
`;
  const { stdout, stderr } = await execute(process.execPath, ['--input-type=module', '--eval', script], { timeout: 30_000 });
  const observedLine = stderr.trim().split(/\r?\n/).at(-1) ?? '';
  return { output: JSON.parse(stdout) as Record<string, unknown>, observed: JSON.parse(observedLine) as {
    code: number; posts: number; queries: number; saveAttempts: number; directory: string; expectedRecord: string;
  } };
}

test('resume preserves the paid task when saving at polling expiry fails', async () => {
  const { output, observed } = await persistenceFailure('resume');
  assert.equal(output.status, 'persistence_failed');
  assert.equal(output.task_id, 'already-paid-task');
  assert.equal(output.remote_status, 'IN_PROGRESS');
  assert.equal(output.record, observed.expectedRecord);
  assert.match(String(output.error), /ENOSPC/);
  assert.equal(observed.code, 2);
  assert.equal(observed.posts, 0);
  assert.equal(observed.queries, 1);
  assert((observed.saveAttempts ?? 0) > 0);
});

test('adopting an existing task preserves its ID when the first record write fails', async () => {
  const { output, observed } = await persistenceFailure('task');
  assert.equal(output.status, 'persistence_failed');
  assert.equal(output.task_id, 'already-paid-task');
  assert.equal(output.remote_status, 'SUCCESS');
  assert.match(relative(observed.directory, String(output.record)), /^\d{14}-.+-run-[a-f0-9]{8}/);
  assert.equal(basename(String(output.record)), 'task.json');
  assert.match(String(output.error), /ENOSPC/);
  assert.equal(observed.code, 2);
  assert.equal(observed.posts, 0);
  assert.equal(observed.queries, 1);
  assert((observed.saveAttempts ?? 0) > 0);
});

test('accepted V3 generation tasks retain their ID if saving fails, without becoming an uncertain new submission', async () => {
  const { output, observed } = await persistenceFailure('generate');
  assert.equal(output.status, 'persistence_failed');
  assert.equal(output.task_id, 'already-paid-task');
  assert.equal(output.remote_status, 'SUCCESS');
  assert.equal(observed.posts, 1);
  assert.equal(observed.queries, 0);
  assert.equal(observed.code, 2);
});
