import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { lstat, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export function normCasePath(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export async function existingOrParentRealpath(path: string, depth = 0): Promise<string> {
  if (depth > 40) throw new Error('Too many symbolic links in path.');
  const absolute = resolve(path);
  try {
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) {
      const target = await readlink(absolute);
      return existingOrParentRealpath(resolve(dirname(absolute), target), depth + 1);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  try {
    return await realpath(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    return join(await existingOrParentRealpath(parent, depth + 1), basename(absolute));
  }
}

export function existingOrParentRealpathSync(path: string, depth = 0): string {
  if (depth > 40) throw new Error('Too many symbolic links in path.');
  const absolute = resolve(path);
  try {
    const info = lstatSync(absolute);
    if (info.isSymbolicLink()) {
      const target = readlinkSync(absolute);
      return existingOrParentRealpathSync(resolve(dirname(absolute), target), depth + 1);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  try {
    return realpathSync(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    return join(existingOrParentRealpathSync(parent, depth + 1), basename(absolute));
  }
}

export async function sameRealPath(a: string, b: string): Promise<boolean> {
  return normCasePath(await existingOrParentRealpath(a)) === normCasePath(await existingOrParentRealpath(b));
}

export async function isRealSubpath(root: string, target: string, allowEqual = false): Promise<boolean> {
  const realRoot = normCasePath(await existingOrParentRealpath(root));
  const realTarget = normCasePath(await existingOrParentRealpath(target));
  const delta = relative(realRoot, realTarget);
  if (!delta) return allowEqual;
  return delta !== '..' && !delta.startsWith(`..${sep}`) && !isAbsolute(delta);
}
