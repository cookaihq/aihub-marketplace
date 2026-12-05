import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, unlink, rmdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createPrivateFile } from './privateFile.js';
import { existingOrParentRealpathSync } from './pathIdentity.js';
const INSTALL_ROOT = fileURLToPath(new URL('../', import.meta.url));
const windowsFileBusy = (error) => process.platform === 'win32' &&
    ['EPERM', 'EACCES', 'EBUSY'].includes(error.code || '');
export function assertOutsideInstallation(path) {
    const install = statSync(INSTALL_ROOT, { bigint: true });
    // Inspect filesystem identities: path strings alone miss symlinks, dangling links, and case-insensitive aliases.
    let ancestor = existingOrParentRealpathSync(path);
    for (;;) {
        try {
            const info = statSync(ancestor, { bigint: true });
            if (info.dev === install.dev && info.ino === install.ino) {
                throw new Error('Task records and outputs must be outside the Plugin installation. Pass --output-dir to a task directory.');
            }
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
        const parent = dirname(ancestor);
        if (parent === ancestor)
            break;
        ancestor = parent;
    }
}
export async function writeJob(path, job) {
    await writePrivateRecord(path, { ...job, updated_at: new Date().toISOString() });
}
export async function writePrivateRecord(path, value) {
    await writePrivateText(path, JSON.stringify(value, null, 2) + '\n');
}
export async function writePrivateText(path, value) {
    assertOutsideInstallation(path);
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${randomUUID()}.tmp`;
    let handle;
    try {
        await createPrivateFile(temp);
        handle = await open(temp, 'r+');
        await handle.writeFile(value);
        await handle.sync();
        await handle.close();
        handle = undefined;
        for (let attempt = 0;; attempt++) {
            try {
                await rename(temp, path);
                break;
            }
            catch (error) {
                if (attempt < 5 && windowsFileBusy(error)) {
                    await delay(20 * (attempt + 1));
                    continue;
                }
                throw error;
            }
        }
    }
    catch (error) {
        await handle?.close().catch(() => { });
        await unlink(temp).catch(() => { });
        throw error;
    }
}
const LEGACY_STATUSES = new Set(['pending', 'processing', 'completed', 'failed']);
export async function readJob(path) {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    if (raw.media === 'understanding' || raw.skill === 'aihub-understanding') {
        throw new Error('Legacy aihub-understanding records are retired in aihub-studio 8.0.0. Use your host native vision for image Q&A or create a new supported multimedia task; no request was resubmitted.');
    }
    if (raw.media === 'document') {
        throw new Error('Legacy document records are retired in aihub-studio 8.0.0. For PDF conversion, see doc2x-v3 (https://api.aihubmax.com/pricing/doc2x-v3); no request was resubmitted.');
    }
    const sub = raw.submission;
    const subTask = sub?.state === 'known' && sub.task && typeof sub.task === 'object' ? sub.task : undefined;
    const isLegacyEv1Task = Boolean(subTask && !raw.protocol && ((typeof subTask.status === 'string' && LEGACY_STATUSES.has(subTask.status) && !subTask.task_id)
        || (typeof subTask.object === 'string' && subTask.object.includes('/e/v1'))
        || JSON.stringify(raw).includes('/e/v1/')));
    if (isLegacyEv1Task) {
        throw new Error('This task record belongs to the legacy /e/v1 gateway, which was retired in aihub-studio 8.0.0. Create a new task using the V3 workflow; no paid request was resubmitted.');
    }
    const job = raw;
    if (job.schema_version !== 1 || !['image', 'video', 'audio'].includes(job.media) ||
        typeof job.skill !== 'string' || typeof job.service_url !== 'string' || typeof job.credential_id !== 'string' ||
        !isAbsolute(job.output_dir || '') || !Array.isArray(job.files) || !Array.isArray(job.failed) || !job.submission ||
        !['submitting', 'submission_unknown', 'not_submitted', 'known'].includes(job.submission.state)) {
        throw new Error('Invalid or unsupported AIhub task record.');
    }
    if (job.submission.state === 'known') {
        const taskId = job.submission.task?.task_id || job.submission.task?.id;
        if (!taskId || typeof taskId !== 'string')
            throw new Error('Task record has no remote task ID.');
    }
    assertOutsideInstallation(path);
    assertOutsideInstallation(job.output_dir);
    return job;
}
/** Exclusive per-record work, including safe recovery after a dead local process. */
export async function withJobLock(path, run) {
    const lockPath = `${path}.lock`;
    const token = `owner-${process.pid}-${randomUUID()}`;
    const candidate = `${lockPath}-${randomUUID()}`;
    let owner;
    let locked = false;
    try {
        await mkdir(candidate);
        owner = await open(join(candidate, token), 'wx', 0o600);
        await owner.writeFile(JSON.stringify({ pid: process.pid }));
        await owner.close();
        owner = undefined;
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                // Publish a populated directory atomically. rename cannot replace another populated lock.
                await rename(candidate, lockPath);
                locked = true;
                break;
            }
            catch (error) {
                const code = error.code;
                if (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(code || '')) {
                    // Windows reports an existing destination directory as EPERM/EACCES/EBUSY.
                    // Only treat concrete contention or transient busy states as retryable; preserve other ACL errors.
                    try {
                        if (!(await lstat(lockPath)).isDirectory()) {
                            if (code === 'EACCES' || code === 'EBUSY') {
                                await delay(15 * (attempt + 1));
                                continue;
                            }
                            throw error;
                        }
                    }
                    catch (probe) {
                        if (probe.code === 'ENOENT') {
                            await delay(15 * (attempt + 1));
                            continue;
                        }
                        throw probe;
                    }
                }
                else if (!['EEXIST', 'ENOTEMPTY'].includes(code || ''))
                    throw error;
                let tokens;
                try {
                    tokens = await readdir(lockPath);
                }
                catch (e) {
                    if (e.code === 'ENOENT')
                        continue;
                    throw e;
                }
                if (tokens.length > 1 || (tokens[0] && !/^owner-\d+-[a-f0-9-]+$/.test(tokens[0])))
                    throw new Error(`Task lock is invalid; inspect ${lockPath}.`);
                const staleToken = tokens[0];
                if (staleToken) {
                    let pid;
                    try {
                        pid = JSON.parse(await readFile(join(lockPath, staleToken), 'utf8')).pid;
                    }
                    catch (e) {
                        if (e.code === 'ENOENT')
                            continue;
                        // Another recoverer can have this exact token open/delete-pending.
                        // A denied read never authorizes deleting an unverified owner.
                        if (windowsFileBusy(e)) {
                            await delay(10);
                            continue;
                        }
                        throw e;
                    }
                    if (!Number.isSafeInteger(pid) || pid <= 0)
                        throw new Error('Invalid task lock owner.');
                    try {
                        process.kill(pid, 0);
                        throw new Error(`Task record is in use by process ${pid}.`);
                    }
                    catch (probe) {
                        if (probe.code !== 'ESRCH')
                            throw probe;
                    }
                    // Delete this exact old token, never a newly acquired owner's token at the same path.
                    try {
                        await unlink(join(lockPath, staleToken));
                    }
                    catch (e) {
                        if (e.code !== 'ENOENT') {
                            if (windowsFileBusy(e)) {
                                await delay(10);
                                continue;
                            }
                            throw e;
                        }
                    }
                }
                await rmdir(lockPath).catch(async (e) => {
                    if (windowsFileBusy(e)) {
                        await delay(10);
                        return;
                    }
                    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code || ''))
                        throw e;
                });
            }
        }
        if (!locked)
            throw new Error('Could not acquire task record lock. Retry resume.');
        return await run();
    }
    finally {
        await owner?.close().catch(() => { });
        await rm(candidate, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }).catch(() => { });
        if (locked) {
            await unlink(join(lockPath, token)).catch(() => { });
            await rmdir(lockPath).catch(() => { });
        }
    }
}
export function recordPath(outputDir, localId) {
    return join(resolve(outputDir), `aihub-${localId}`, 'task.json');
}
