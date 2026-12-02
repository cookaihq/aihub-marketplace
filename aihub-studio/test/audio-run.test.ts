import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { fixtureTransport, readMultipartUpload } from './fixture-transport.js';
const exec = promisify(execFile);
async function fixture(large = false) {
  const dir = await mkdtemp(join(tmpdir(), 'aihub-audio-run-'));
  const source = join(dir, '录音.wav');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${large ? 300 : 1}`, '-ac', '2', source]);
  const state = { uploads: 0, posts: [] as string[], queries: [] as string[], queryFail: false, downloadFail: false, uploadFail: false,
    rejectUploadAt: 0, retryAfter: '', submitUnknown: false,
    terminal: false, terminalAt: 0, inline: false, visible: ['paraformer-v2','paraformer-8k-v2'], uploadSizes: [] as number[],
    receiptGets: 0, receiptStatus: 200, receiptBytes: Buffer.alloc(0), submittedUrls: [] as string[] };
  let base = '';
  const terminal = (id:string, model:string) => (state.terminal && model === 'paraformer-v2') || Number(id) === state.terminalAt;
  const task = (id: string, model: string, completed: boolean) => ({ id, model, status: terminal(id,model) ? 'failed' : completed ? 'completed' : 'pending',
    ...(terminal(id,model) ? { error: { code: 'model_unavailable' } } : {}),
    results: state.inline ? [{ transcripts: [{ text: '第一句。第二句。', sentences: [{ text: '第一句。', begin_time: 0, end_time: 200 }, { text: '第二句。', begin_time: 300, end_time: 800 }] }] }] : [{ transcription_url: `${base}/result/${id}` }] });
  const server = createServer(async (req,res) => {
    const json = (value: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (req.url === '/v1/models') return json({ data: state.visible.map(id => ({ id })) });
    if (req.method === 'GET' && req.url === '/recovered.wav?signature=synthetic-receipt') {
      state.receiptGets++;
      assert.equal(req.headers.authorization, undefined);
      return res.writeHead(state.receiptStatus).end(state.receiptBytes);
    }
    if (req.method === 'POST') {
      if (req.url === '/v3/task/submit') {
        const { bytes, form, filename } = await readMultipartUpload(req);
        state.uploads++; state.uploadSizes.push(bytes.length);
        assert.equal(form.get('model'), 'aihub-file-upload');
        assert.equal(form.get('auto_cleanup'), null);
        if (state.uploadFail) return json({ error: { code: 'uncertain' } }, 503);
        if (state.uploads === state.rejectUploadAt) {
          if (state.retryAfter) res.setHeader('Retry-After', state.retryAfter);
          return json({ error: { code: 'storage_quota_exceeded' } }, 403);
        }
        return json({ id: `file-${state.uploads}`, size: bytes.length, filename, url: `${base}/uploaded/${state.uploads}`, created: 0, expires_at: 86400 });
      }
      let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw);
      state.posts.push(body.model);
      state.submittedUrls.push(body.file_urls[0]);
      if (state.submitUnknown) return json({ error: { code: 'uncertain' } }, 503);
      return json(task(String(state.posts.length), body.model, state.inline || state.terminal));
    }
    if (req.url?.startsWith('/e/v1/tasks/')) {
      state.queries.push(req.url);
      if (state.queryFail) return json({ error: { code: 'denied' } }, 403);
      const id = req.url.split('/').at(-1)!; return json(task(id, state.posts[Number(id)-1]!, true));
    }
    if (req.url?.startsWith('/result/')) {
      if (state.downloadFail) return json({ error: 'missing' }, 404);
      return json({ transcripts: [{ channel_id: 0, text: `片段${req.url.split('/').at(-1)}全文。后一句。`, sentences: [
        { text: `片段${req.url.split('/').at(-1)}全文。`, begin_time: 0, end_time: 200, speaker_id: 0 }, { text: '后一句。', begin_time: 300, end_time: 800, speaker_id: 0 }] }] });
    }
    res.writeHead(404); res.end();
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening'); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = join(dir,'request.json');
  await writeFile(request, JSON.stringify({ operation:'audio-transcribe', original_request:'完整转写录音，保留时间戳与说话人', inputs:{ audios:[source] } }));
  const call = async (...args: string[]) => {
    const entry = process.platform === 'win32' ? 'powershell.exe' : process.execPath;
    const command = process.platform === 'win32' ? ['-NoProfile','-NonInteractive','-File',resolve('scripts/aihub.ps1')] : [resolve('scripts/aihub.mjs')];
    let stdout: string;
    try { ({ stdout } = await exec(entry, [...command,...args,'--skill','aihub-audio','--no-global-config'], { cwd:dir, timeout:90_000, windowsHide:true,
      env: { ...process.env, ...fixtureTransport(base), AIHUB_API_KEY:'synthetic-audio-key', AIHUB_AUDIO_MODELS:'paraformer-v2,paraformer-8k-v2', AIHUB_MODEL_FALLBACK_POLICY:'auto', AIHUB_MODEL_MAX_ATTEMPTS:'', AIHUB_RESULT_CHECK_ENABLED:'1', AIHUB_RESULT_CHECK_PROVIDER:'host' } })); }
    catch(error) { stdout = (error as {stdout:string}).stdout; }
    assert.ok(!stdout.includes('synthetic-audio-key')); return JSON.parse(stdout);
  };
  return { dir, source, request, state, call, base, start:(...args: string[])=>call('run','--request-file',request,'--output-dir',dir,...args),
    close:async()=>{ server.closeAllConnections(); await new Promise<void>(r=>server.close(()=>r())); await rm(dir,{recursive:true,force:true}); } };
}

test('native packaged entry splits over 50 MiB, resumes query/download failures once, and delivers full structured text', async () => {
  const f = await fixture(true);
  try {
    const start = await f.start(); assert.equal(start.status,'submitted', JSON.stringify(start)); assert.equal(f.state.posts.length,1);
    assert.ok(start.result.fragments.length > 1); assert.ok(start.result.fragments.every((p: any)=>p.bytes <= 50*1024**2*0.9));
    assert.ok(start.result.fragments.every((p: {path: string}) => p.path.endsWith('.flac')));
    assert.ok(start.result.fragments.reduce((total: number, p: {bytes: number}) => total + p.bytes, 0) < start.result.sources[0].bytes);
    const more = ()=>f.call('continue','--record',start.run_record,'--wait-seconds','0');
    f.state.queryFail = true; assert.equal((await more()).status,'query_failed'); assert.equal(f.state.posts.length,1);
    f.state.queryFail = false; f.state.downloadFail = true; assert.equal((await more()).status,'download_failed'); assert.equal(f.state.posts.length,1);
    f.state.downloadFail = false;
    let done = await more(); for(let i=0;i<8&&done.status!=='delivered';i++) done = await more();
    assert.equal(done.status,'delivered'); assert.equal(f.state.posts.length,start.result.fragments.length); assert.equal(f.state.uploads,f.state.posts.length);
    const merged = JSON.parse(await readFile(done.files.find((file:any)=>file.mime_type==='application/json').path,'utf8'));
    assert.ok(merged.text.includes('片段1全文。\n后一句。')); assert.ok(merged.text.includes('片段2全文。\n后一句。'));
    assert.ok(merged.segments[2].start > 200); assert.notEqual(merged.segments[0].speaker,merged.segments[2].speaker);
    assert.ok(done.result_check.sources[0].path); assert.equal(done.result_check.sources[0].measurements.duration_seconds,300);
    const review = done.result_check;
    const assets = [...review.artifacts, ...review.sources];
    const report = join(f.dir,'partial-review.json');
    await writeFile(report, JSON.stringify({ findings: review.requirements.map((r:any) => ({requirement_id:r.id,verdict:'matched',
      evidence:assets.map((a:any)=>({asset_id:a.id,observation:'Synthetic fixture check',location:'first second only'}))})),
      coverage:assets.map((a:any)=>({asset_id:a.id,complete:true,note:'Claimed full, but only one second observed',
        ...(a.type==='audio_url'?{time_ranges:[[0,1]],audio_checked:true}:{})})) }));
    const checked = await f.call('review-submit','--record',start.run_record,'--review-token',review.review_token,'--review-file',report);
    assert.equal(checked.status,'inconclusive');
    const again = await more(); assert.equal(again.status,'delivered'); assert.equal(f.state.posts.length,2);
  } finally { await f.close(); }
});

test('upload/submission uncertainty persists across native CLI processes without replacement requests', async () => {
  for (const phase of ['upload','submit']) {
    const f = await fixture();
    try {
      f.state.uploadFail = phase==='upload'; f.state.submitUnknown = phase==='submit';
      const first = await f.start(); assert.equal(first.status,phase==='upload'?'upload_unknown':'submission_unknown');
      f.state.uploadFail=false; f.state.submitUnknown=false;
      assert.equal((await f.call('upload-recover','--record',first.run_record,'--retry-fragment','0')).status, 'recovery_failed');
      const next = await f.call('continue','--record',first.run_record,'--wait-seconds','0');
      assert.equal(next.status,first.status); assert.equal(f.state.uploads,1); assert.equal(f.state.posts.length,phase==='upload'?0:1);
    } finally { await f.close(); }
  }
});

test('registers a checked stream receipt for an interrupted old run and reuses it on the same run exactly once', async () => {
  const f = await fixture(true);
  try {
    f.state.uploadFail = true;
    const first = await f.start();
    assert.equal(first.status, 'upload_unknown', JSON.stringify(first));
    const run = JSON.parse(await readFile(first.run_record, 'utf8'));
    const audioPath = run.attempts[0].audio_record;
    const audio = JSON.parse(await readFile(audioPath, 'utf8'));
    // Match the on-disk 6.6.2 child contract and state after the caller was killed.
    audio.contract.upload.endpoint = '/e/v1/files/upload/base64';
    audio.contract.upload.max_bytes = 20 * 1024 * 1024;
    audio.parts[0].upload = { state: 'uploading' };
    await writeFile(audioPath, JSON.stringify(audio));
    const part = audio.parts[0];
    const receiptPath = join(f.dir, 'stream-receipt.json');
    const receiptUrl = `${f.base}/recovered.wav?signature=synthetic-receipt`;
    const evidence = { run_id: run.id, credential_id: run.credential_id, service_url: run.service_url,
      endpoint: '/e/v1/files/upload/stream', upload_http_status: 200, file: part.path, bytes: part.bytes, sha256: part.sha256,
      receipt: { id: 'reconciled', filename: 'part-1.wav', url: receiptUrl, size: part.bytes, created: 1795810719 } };
    const recover = async (receipt: typeof evidence) => {
      await writeFile(receiptPath, JSON.stringify(receipt));
      return f.call('upload-recover', '--record', first.run_record, '--receipt-file', receiptPath);
    };
    assert.equal((await recover({ ...evidence, run_id: 'wrong' })).status, 'recovery_failed');
    assert.equal((await recover({ ...evidence, credential_id: 'wrong' })).status, 'recovery_failed');
    assert.equal(f.state.receiptGets, 0);

    f.state.receiptStatus = 403;
    const inaccessible = await recover(evidence);
    assert.equal(inaccessible.status, 'recovery_failed');
    assert.ok(!JSON.stringify(inaccessible).includes('synthetic-receipt'));
    f.state.receiptStatus = 200;
    f.state.receiptBytes = Buffer.alloc(part.bytes, 1);
    const altered = await recover(evidence);
    assert.equal(altered.status, 'recovery_failed');
    assert.match(altered.error, /SHA-256/);
    assert.equal(JSON.parse(await readFile(audioPath, 'utf8')).parts[0].upload.state, 'uploading');
    assert.equal(f.state.posts.length, 0);

    f.state.receiptBytes = await readFile(part.path);
    const ready = await recover(evidence);
    assert.equal(ready.status, 'upload_recovery_ready', JSON.stringify(ready));
    assert.equal(ready.fragment_index, 0);
    assert.ok(!JSON.stringify(ready).includes('synthetic-receipt'));
    const recoveredRecord = await readFile(audioPath, 'utf8');
    assert.equal((await recover(evidence)).status, 'upload_recovery_ready');
    assert.equal(await readFile(audioPath, 'utf8'), recoveredRecord);
    assert.equal(f.state.uploads, 1);
    assert.equal(f.state.posts.length, 0);
    assert.equal(JSON.parse(await readFile(first.run_record, 'utf8')).attempts[0].submitted, false);

    const more = () => f.call('continue', '--record', first.run_record, '--wait-seconds', '0');
    f.state.uploadFail = false;
    f.state.inline = true;
    let done = await more();
    for (let i = 0; i < 4 && done.status !== 'delivered'; i++) done = await more();
    assert.equal(done.status, 'delivered', JSON.stringify(done));
    assert.equal(done.run_record, first.run_record);
    assert.equal(f.state.submittedUrls[0], receiptUrl);
    assert.equal(f.state.posts.length, audio.parts.length);
    assert.equal(f.state.uploads, audio.parts.length); // First POST was uncertain; only remaining fragments uploaded.
    assert.equal((await more()).status, 'delivered');
    assert.equal(f.state.posts.length, audio.parts.length);
  } finally { await f.close(); }
});

test('reopens a legacy failed run at the 12th upload and survives an interruption between record writes', async () => {
  const f = await fixture();
  try {
    f.state.inline = true;
    f.state.rejectUploadAt = 12;
    await writeFile(f.request, JSON.stringify({ operation: 'audio-transcribe', original_request: '接续原录音',
      inputs: { audios: Array<string>(13).fill(f.source) } }));
    let first = await f.start('--wait-seconds', '60');
    for (let i = 0; first.status === 'waiting' && i < 5; i++) {
      first = await f.call('continue', '--record', first.run_record, '--wait-seconds', '60');
    }
    assert.equal(first.status, 'upload_rejected', JSON.stringify(first));
    assert.equal(first.result.fragment_index, 11);
    assert.equal(first.next_action, undefined);
    assert.equal(f.state.posts.length, 11);
    assert.equal(f.state.uploads, 12);
    const run = JSON.parse(await readFile(first.run_record, 'utf8'));
    assert.equal(run.attempts[0].state, 'active');
    const audioPath = run.attempts[0].audio_record;
    const audio = JSON.parse(await readFile(audioPath, 'utf8'));
    assert.equal(audio.status, 'upload_rejected');
    assert.equal(audio.parts[11].upload.state, 'rejected');
    assert.ok(audio.parts.slice(0, 11).every((p: {result: {status: string}}) => p.result.status === 'delivered'));
    run.status = 'failed';
    run.attempts[0].state = 'finished';
    const legacy = JSON.stringify(run);
    await writeFile(first.run_record, legacy);

    const part = audio.parts[11];
    const receiptPath = join(f.dir, 'receipt.json');
    const receiptUrl = `${f.base}/recovered.wav?signature=synthetic-receipt`;
    const evidence = { run_id: run.id, credential_id: run.credential_id, service_url: run.service_url,
      endpoint: '/e/v1/files/upload/stream', upload_http_status: 200, file: part.path, bytes: part.bytes, sha256: part.sha256,
      receipt: { id: 'reconciled-twelve', filename: 'part-12.wav', url: receiptUrl, size: part.bytes, created: 1795810719 } };
    const more = () => f.call('continue','--record',first.run_record,'--wait-seconds','60');
    assert.equal((await more()).status, 'failed');
    const recover = async (receipt = evidence) => {
      await writeFile(receiptPath, JSON.stringify(receipt));
      return f.call('upload-recover', '--record', first.run_record, '--receipt-file', receiptPath);
    };
    const originalBytes = await readFile(part.path);
    await writeFile(part.path, Buffer.alloc(part.bytes));
    assert.match((await recover()).error, /Prepared audio changed/);
    await writeFile(part.path, originalBytes);
    assert.equal((await recover({ ...evidence, sha256: 'altered' })).status, 'recovery_failed');
    assert.equal((await recover({ ...evidence, service_url: 'https://different.invalid' })).status, 'recovery_failed');
    assert.equal((await recover({ ...evidence, file: audio.parts[12].path })).status, 'recovery_failed');
    assert.equal(f.state.receiptGets, 0);
    assert.equal(await readFile(first.run_record, 'utf8'), legacy);

    f.state.receiptBytes = originalBytes;
    const ready = await recover();
    assert.equal(ready.status, 'upload_recovery_ready', JSON.stringify(ready));
    assert.equal(ready.fragment_index, 11);
    const childAfterRecovery = await readFile(audioPath, 'utf8');
    const parentAfterRecovery = await readFile(first.run_record, 'utf8');
    assert.equal(JSON.parse(parentAfterRecovery).attempts[0].state, 'active');
    await writeFile(first.run_record, legacy); // Simulate termination after saving the receipt but before reopening the attempt.
    assert.equal((await recover()).status, 'upload_recovery_ready');
    assert.equal(await readFile(first.run_record, 'utf8'), parentAfterRecovery);
    assert.equal(await readFile(audioPath, 'utf8'), childAfterRecovery);
    assert.equal(f.state.receiptGets, 2);
    assert.equal(f.state.uploads, 12);
    assert.equal(f.state.posts.length, 11);

    const result = await more();
    assert.equal(result.status, 'delivered', JSON.stringify(result));
    assert.equal(result.run_record, first.run_record);
    assert.equal(f.state.submittedUrls[11], receiptUrl);
    assert.equal(f.state.uploads, 13);
    assert.equal(f.state.posts.length, 13);
    assert.equal(f.state.queries.length, 0);
    assert.equal(JSON.parse(await readFile(first.run_record, 'utf8')).id, run.id);
    const completed = JSON.parse(await readFile(audioPath, 'utf8'));
    assert.deepEqual(completed.parts.slice(0, 11), audio.parts.slice(0, 11));
    assert.deepEqual(result.result.fragments.map((p: {path: string}) => p.path), audio.parts.map((p: {path: string}) => p.path));
    assert.equal((await more()).status, 'delivered');
    assert.equal(f.state.posts.length, 13);
    assert.equal((await recover()).status, 'recovery_failed');
  } finally { await f.close(); }
});

test('definite rejection waits for an explicit same-fragment retry and respects the server cooldown', async () => {
  const f = await fixture();
  try {
    f.state.inline = true;
    f.state.rejectUploadAt = 1;
    f.state.retryAfter = '120';
    const first = await f.start();
    assert.equal(first.status, 'upload_rejected', JSON.stringify(first));
    const more = () => f.call('continue','--record',first.run_record,'--wait-seconds','0');
    const retry = (index: string) => f.call('upload-recover','--record',first.run_record,'--retry-fragment',index);
    assert.equal((await more()).status, 'upload_rejected');
    assert.match((await retry('1')).error, /current definitely rejected fragment/);
    assert.match((await retry('0')).error, /waiting until/);
    assert.equal(f.state.uploads, 1);
    assert.equal(f.state.posts.length, 0);

    const audioPath = first.result.transcription_record;
    const audio = JSON.parse(await readFile(audioPath, 'utf8'));
    audio.parts[0].upload.retry_not_before = Date.now() - 1; // Simulate the persisted cooldown expiring.
    await writeFile(audioPath, JSON.stringify(audio));
    assert.equal((await retry('0')).status, 'upload_recovery_ready');
    const retryRecord = await readFile(audioPath, 'utf8');
    assert.equal((await retry('0')).status, 'upload_recovery_ready');
    assert.equal(await readFile(audioPath, 'utf8'), retryRecord);
    assert.equal(f.state.uploads, 1);
    assert.equal((await more()).status, 'delivered');
    assert.equal((await more()).status, 'delivered');
    assert.equal(f.state.uploads, 2);
    assert.equal(f.state.posts.length, 1);
  } finally { await f.close(); }
});

test('whole small audio stays one file; permitted fallback rechecks 8 kHz constraints and inline JSON remains resumable', async () => {
  const f = await fixture();
  try {
    f.state.inline = true; f.state.terminal = true;
    const done = await f.start(); assert.equal(done.status,'delivered'); assert.deepEqual(f.state.posts,['paraformer-v2','paraformer-8k-v2']);
    const run = JSON.parse(await readFile(done.run_record,'utf8'));
    const first = JSON.parse(await readFile(run.attempts[0].audio_record,'utf8'));
    const second = JSON.parse(await readFile(run.attempts[1].audio_record,'utf8'));
    assert.equal(first.parts.length,1); assert.equal(first.parts[0].boundary,'whole'); assert.equal(first.parts[0].sample_rate,48000);
    assert.equal(second.parts.length,1); assert.equal(second.parts[0].sample_rate,8000);
    assert.equal(done.result.text,'第一句。\n第二句。');
    await f.call('resume','--record',second.parts[0].task_record,'--wait-seconds','0');
    assert.equal(f.state.posts.length,2);
  } finally { await f.close(); }
});

test('a terminal failure after partial success preserves completed parts without model fallback or resubmission', async () => {
  const f = await fixture();
  try {
    f.state.inline = true; f.state.terminalAt = 2;
    await writeFile(join(f.dir,'request.json'), JSON.stringify({operation:'audio-transcribe',original_request:'转写两个录音',inputs:{audios:[f.source,f.source]}}));
    let first = await f.start();
    for (let i=0;i<4 && first.status!=='failed';i++) first = await f.call('continue','--record',first.run_record);
    assert.equal(first.status,'failed'); assert.equal(first.result.status,'transcription_failed');
    assert.deepEqual(f.state.posts,['paraformer-v2','paraformer-v2']);
    assert.equal(first.result.fragments[0].status,'delivered');
    assert.equal(first.result.fragments[1].status,'remote_failed');
    assert.ok(first.files.length > 0);
    const next = await f.call('continue','--record',first.run_record);
    assert.equal(next.status,'failed'); assert.equal(f.state.posts.length,2);
  } finally { await f.close(); }
});

test('retries a rejected fragment on a legacy 6.6.5 stream-contract run via aihub-file-upload without re-submitting delivered fragments', async () => {
  const f = await fixture();
  try {
    f.state.inline = true;
    f.state.rejectUploadAt = 2;
    await writeFile(f.request, JSON.stringify({ operation: 'audio-transcribe', original_request: '接续 6.6.5 遗留长录音',
      inputs: { audios: [f.source, f.source] } }));
    const first = await f.start('--wait-seconds', '60');
    assert.equal(first.status, 'upload_rejected', JSON.stringify(first));
    assert.equal(first.result.fragment_index, 1);
    assert.equal(f.state.posts.length, 1);
    assert.equal(f.state.uploads, 2);

    const run = JSON.parse(await readFile(first.run_record, 'utf8'));
    const audioPath = run.attempts[0].audio_record;
    const audio = JSON.parse(await readFile(audioPath, 'utf8'));
    // Replicate a 6.6.3/6.6.5 on-disk transcription contract (20 MiB stream upload).
    audio.contract.upload = { endpoint: '/e/v1/files/upload/stream', max_bytes: 20 * 1024 * 1024, basis: 'client-adapter-bound' };
    await writeFile(audioPath, JSON.stringify(audio));

    const ready = await f.call('upload-recover', '--record', first.run_record, '--retry-fragment', '1');
    assert.equal(ready.status, 'upload_recovery_ready', JSON.stringify(ready));
    assert.equal(ready.fragment_index, 1);

    const done = await f.call('continue', '--record', first.run_record, '--wait-seconds', '60');
    assert.equal(done.status, 'delivered', JSON.stringify(done));
    assert.equal(f.state.uploads, 3);
    assert.equal(f.state.posts.length, 2);
    const completed = JSON.parse(await readFile(audioPath, 'utf8'));
    assert.deepEqual(completed.parts[0], audio.parts[0]);
    assert.equal(completed.parts[1].upload.result.expires_at, 86400);
  } finally { await f.close(); }
});
