import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import path from 'node:path';
import { runCommand } from '../child-processes.ts';
import { copyFile, link, lstat, mkdtemp, open, readdir, readFile, readlink, rename, rm, rmdir, symlink, unlink } from '../projects/project-files.ts';

const key = 'opentv_srt_v1';
const NO_HARDLINK_CODES = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EPERM', 'EACCES', 'EMLINK']);

interface InstalledSubtitle {
  tag?: string;
  allowSharedLink?: boolean;
  keepWithdrawn?: boolean;
}

function buildTag(info: { dev: bigint; ino: bigint; mtimeNs: bigint }, bytes?: Buffer) {
  const hash = createHash('sha256').update([info.dev, info.ino, info.mtimeNs, ''].join(':'));
  if (bytes) hash.update(bytes);
  return hash;
}

// A name alone never proves ownership. Bind the movie to these exact bytes
// and this file, so even a replacement with identical text is left alone.
async function fingerprint(file: string, maxLinks = 1n): Promise<string | undefined> {
  const info = await lstat(file, { bigint: true });
  if (!info.isFile() || info.nlink < 1n || info.nlink > maxLinks || !info.ino) return;
  const hash = buildTag(info);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function metadataArgs(tag?: string): string[] {
  return tag ? ['-movflags', '+faststart+use_metadata_tags', '-metadata', key + '=' + tag]
    : ['-movflags', '+faststart', '-metadata', key + '='];
}

export async function sidecarMetadata(srt?: string): Promise<string[]> {
  return metadataArgs(srt ? await fingerprint(srt) : undefined);
}

async function generatedSidecar(movie: string, srt: string, ffprobe?: string, signal?: AbortSignal) {
  try {
    if (!ffprobe || !(await lstat(srt)).isFile() || !(await lstat(movie)).isFile()) return;
    const { stdout } = await runCommand(ffprobe, [
      '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
      '-show_entries', 'format_tags=' + key, '-of', 'json', path.resolve(movie),
    ], { signal, timeout: 15_000, maxBuffer: 64 * 1024 });
    const tag = JSON.parse(stdout).format?.tags?.[key];
    if (typeof tag === 'string' && tag === await fingerprint(srt)) return tag;
  } catch {
    signal?.throwIfAborted();
    // Unknown, unreadable or legacy pair. Never infer ownership from SRT formatting.
  }
}

// Leave the original file in staging if both the movie write and rollback failed.
export class SubtitleRestoreError extends AggregateError {}

// An editor can write through an open handle even after our last fingerprint.
// Move the original inode out of staging so those writes remain recoverable.
async function keepSubtitle(source: string) {
  const recovery = await mkdtemp(path.join(path.dirname(path.dirname(source)), '.opentv-recovery-'));
  try {
    await rename(source, path.join(recovery, path.basename(source)));
  } catch (error) {
    try {
      await rmdir(recovery);
    } catch {
      // fail-open: preserve the original rename error if removing the empty recovery directory fails.
    }
    throw error;
  }
}

// Remove temporary media from staging while keeping preserved subtitle inodes intact.
async function pruneStaging(stagingDir: string, keep: ReadonlySet<string>, outputDir: string) {
  const rel = path.relative(path.resolve(stagingDir), path.resolve(outputDir));
  if (!rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) return;
  let entries: string[];
  try {
    entries = await readdir(stagingDir);
  } catch {
    // fail-open: leave staging intact if its contents cannot be listed.
    return;
  }
  for (const entry of entries) {
    if (keep.has(entry)) continue;
    try {
      await rm(path.join(stagingDir, entry), { recursive: true, force: true });
    } catch {
      // fail-open: continue removing remaining temporary media when one entry cannot be deleted.
    }
  }
}

async function readHandleBytes(handle: Awaited<ReturnType<typeof open>>, size: number): Promise<Buffer> {
  const buf = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(buf, offset, size - offset, offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  return buf.subarray(0, offset);
}

// Re-verify inode, final post-close timestamp, and bytes after closing the write handle.
async function verifyClosedInstall(
  destination: string,
  expected: { dev: bigint; ino: bigint },
  bytes: Buffer,
): Promise<string | undefined> {
  const linkInfo = await lstat(destination, { bigint: true });
  if (
    !linkInfo.isFile() ||
    linkInfo.nlink !== 1n ||
    linkInfo.dev !== expected.dev ||
    linkInfo.ino !== expected.ino ||
    linkInfo.size !== BigInt(bytes.length)
  ) {
    return;
  }
  const handle = await open(destination, constants.O_RDONLY);
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.dev !== expected.dev ||
      before.ino !== expected.ino ||
      before.size !== BigInt(bytes.length)
    ) {
      return;
    }
    const actual = bytes.length > 0 ? await readHandleBytes(handle, bytes.length) : Buffer.alloc(0);
    const after = await handle.stat({ bigint: true });
    if (after.mtimeNs !== before.mtimeNs || after.size !== BigInt(bytes.length) || !actual.equals(bytes)) {
      return;
    }
    return buildTag(after, bytes).digest('hex');
  } finally {
    await handle.close();
  }
}

// Both paths refuse an occupied destination. Only a hard link keeps an
// editor's open handle attached to the restored file.
async function restoreSubtitle(source: string, destination: string) {
  const info = await lstat(source);
  if (info.isSymbolicLink()) {
    await symlink(await readlink(source, 'buffer'), destination);
    await unlink(source);
    return;
  }
  try {
    await link(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !NO_HARDLINK_CODES.has(code)) throw error;
    if (!info.isFile()) throw error;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
    await keepSubtitle(source);
    return;
  }
  await unlink(source);
}

// Publish exclusively so a subtitle created after backup is never clobbered.
async function installSubtitle(
  source: string,
  destination: string,
  stagedTag: string | undefined,
  onInstalled: (owner: InstalledSubtitle) => void,
) {
  try {
    await link(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !NO_HARDLINK_CODES.has(code)) throw error;
    const bytes = await readFile(source);
    const handle = await open(destination, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL);
    let owner: InstalledSubtitle = {};
    let postVerify: { dev: bigint; ino: bigint; bytes: Buffer; keepWithdrawn?: boolean } | undefined;
    try {
      await handle.writeFile(bytes);
      const info = await handle.stat({ bigint: true });
      if (info.isFile() && info.ino && info.size === BigInt(bytes.length)) {
        postVerify = { dev: info.dev, ino: info.ino, bytes };
        owner = { tag: buildTag(info, bytes).digest('hex') };
      }
    } catch (writeError) {
      try {
        const info = await handle.stat({ bigint: true });
        if (info.isFile() && info.ino && info.size <= BigInt(bytes.length)) {
          const size = Number(info.size);
          const actual = size > 0 ? await readHandleBytes(handle, size) : Buffer.alloc(0);
          const afterRead = await handle.stat({ bigint: true });
          if (
            afterRead.mtimeNs === info.mtimeNs &&
            afterRead.size === BigInt(actual.length) &&
            bytes.subarray(0, actual.length).equals(actual)
          ) {
            postVerify = { dev: afterRead.dev, ino: afterRead.ino, bytes: actual, keepWithdrawn: true };
            owner = { tag: buildTag(afterRead, actual).digest('hex'), keepWithdrawn: true };
          }
        }
      } catch {
        // fail-open: leave destination untagged if the failed descriptor cannot be verified.
      }
      throw writeError;
    } finally {
      try {
        await handle.close();
        if (postVerify) {
          try {
            const postTag = await verifyClosedInstall(destination, postVerify, postVerify.bytes);
            if (postTag) owner = { tag: postTag, keepWithdrawn: postVerify.keepWithdrawn };
          } catch {
            // fail-open: keep the pre-close tag if post-close verification cannot read the file.
          }
        }
      } finally {
        onInstalled(owner);
      }
    }
    await unlink(source);
    return;
  }
  onInstalled({ tag: stagedTag, allowSharedLink: true });
  await unlink(source);
  onInstalled({ tag: stagedTag });
}

async function withdrawSubtitle(srt: string, withdrawPath: string, owner?: InstalledSubtitle) {
  // Without an ownership tag we must never discard the file; leave it in place for open handles.
  if (!owner?.tag) return;
  // Separate withdrawPath avoids a POSIX same-inode no-op if stagedSrt is still hard-linked.
  try {
    await rename(srt, withdrawPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const maxLinks = owner.allowSharedLink ? 2n : 1n;
  if (await fingerprint(withdrawPath, maxLinks) !== owner.tag) {
    await restoreSubtitle(withdrawPath, srt);
    return;
  }
  if (owner.keepWithdrawn) {
    await keepSubtitle(withdrawPath);
  }
}

// Only serialize publication. Encoding separate jobs can still run concurrently.
const publishing = new Map<string, Promise<void>>();

export async function publishStitch(
  stagedMovie: string,
  outputPath: string,
  stagedSrt: string | undefined,
  ffprobe?: string,
  signal?: AbortSignal,
  ffmpeg?: string,
  onPublishedSize?: (sizeBytes: number) => void,
): Promise<'keep-staging' | void> {
  const id = path.resolve(outputPath).toLowerCase();
  const pending = publishing.get(id);
  const { promise, resolve } = Promise.withResolvers<void>();
  publishing.set(id, promise);
  try {
    await pending;
    signal?.throwIfAborted();
    const srt = outputPath.replace(/\.mp4$/i, '.srt');
    const stagingDir = path.dirname(stagedMovie);
    const backup = path.join(stagingDir, 'previous.srt');
    const retire = !stagedSrt && srt !== outputPath && await generatedSidecar(outputPath, srt, ffprobe, signal);
    const stagedTag = stagedSrt ? await fingerprint(stagedSrt) : undefined;
    const withdrawPath = path.join(stagingDir, 'withdrawn.srt');
    let moved = false;
    if (stagedSrt || retire) {
      try {
        const info = await lstat(srt);
        if (!info.isFile() && !(stagedSrt && info.isSymbolicLink())) {
          throw new Error('Expected a regular subtitle file');
        }
        signal?.throwIfAborted();
        await rename(srt, backup);
        moved = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || retire) throw error;
      }
    }
    let installedOwner: InstalledSubtitle | undefined;
    try {
      if (retire && await fingerprint(backup) !== retire) throw new Error('Subtitles changed during export');
      if (stagedSrt) {
        await installSubtitle(stagedSrt, srt, stagedTag, owner => {
          installedOwner = owner;
        });
      }
      let movieToPublish = stagedMovie;
      if (stagedSrt && ffmpeg && installedOwner?.tag && installedOwner.tag !== stagedTag) {
        const retaggedMovie = path.join(stagingDir, 'retagged.mp4');
        await runCommand(ffmpeg, [
          '-y', '-i', stagedMovie, '-map', '0', '-c', 'copy',
          ...metadataArgs(installedOwner.tag), retaggedMovie,
        ], { signal, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
        movieToPublish = retaggedMovie;
      }
      const publishedSize = onPublishedSize ? (await lstat(movieToPublish)).size : undefined;
      signal?.throwIfAborted();
      await rename(movieToPublish, outputPath);
      if (publishedSize !== undefined) onPublishedSize?.(publishedSize);
    } catch (error) {
      // Free temporary movie media (including incomplete remuxes) before rollback copies.
      const keep = new Set<string>();
      if (moved) keep.add(path.basename(backup));
      if (installedOwner) keep.add(path.basename(withdrawPath));
      if (stagedSrt && path.resolve(path.dirname(stagedSrt)) === path.resolve(stagingDir)) {
        keep.add(path.basename(stagedSrt));
      }
      await pruneStaging(stagingDir, keep, path.dirname(outputPath));
      const rollbackErrors: unknown[] = [];
      if (installedOwner) {
        try {
          await withdrawSubtitle(srt, withdrawPath, installedOwner);
        } catch (withdrawError) {
          rollbackErrors.push(withdrawError);
        }
      }
      if (moved) {
        try {
          await restoreSubtitle(backup, srt);
        } catch (restoreError) {
          rollbackErrors.push(restoreError);
        }
      }
      if (rollbackErrors.length > 0) {
        throw new SubtitleRestoreError([error, ...rollbackErrors], 'Could not restore subtitles from staging');
      }
      throw error;
    }
    if (retire) {
      // The movie is committed. A failed check or a competing save must
      // preserve the backup without rolling back the successful export.
      try {
        if (await fingerprint(backup) !== retire) {
          await restoreSubtitle(backup, srt);
          return;
        }
      } catch {
        // fail-open: the movie is already published and we retain the original for recovery below.
      }
      try {
        await keepSubtitle(backup);
      } catch {
        await pruneStaging(stagingDir, new Set([path.basename(backup)]), path.dirname(outputPath));
        return 'keep-staging';
      }
    }
  } finally {
    resolve();
    if (publishing.get(id) === promise) publishing.delete(id);
  }
}
