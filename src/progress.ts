import { copyFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { errorMessage } from "./error-utils";
import { KeshaError } from "./engine/events";
import { log } from "./log";

const BAR_WIDTH = 20;
const DEFAULT_ESTIMATED_PROGRESS_MS = 30 * 60 * 1000;

export function formatBytes(bytes: number): string {
  return `${(bytes / 1000 / 1000).toFixed(1)}MB`;
}

function bar(pct: number): string {
  const filled = Math.round((pct / 100) * BAR_WIDTH);
  return "█".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
}

export function formatProgressBar(label: string, downloaded: number, total: number): string {
  const pct = total <= 0 ? 0 : Math.min(100, Math.floor((downloaded / total) * 100));
  return `${label}  [${bar(pct)}] ${pct}%  ${formatBytes(downloaded)}/${formatBytes(total)}`;
}

export function formatPercentProgress(label: string, percent: number): string {
  const pct = Math.max(0, Math.min(100, Math.floor(percent)));
  return `${label}  [${bar(pct)}] ${pct}%`;
}

/**
 * Time-based estimate for work that reports no progress of its own: 0 before it starts,
 * then 1..99 — never 100, which only `finish` may claim. Exported for the test.
 */
export function estimatePercent(elapsedMs: number, estimatedTotalMs: number): number {
  if (elapsedMs <= 0) return 0;
  const targetMs = Math.max(1, estimatedTotalMs);
  return Math.max(1, Math.min(99, Math.floor((elapsedMs / targetMs) * 99)));
}

// Whatever was painted on the row before, by this bar or another, would show past a shorter frame (#1440).
const ERASE_TO_EOL = "\x1b[K";

/** Cuts `text` to `max` terminal columns, ending in `…` when cut; wide (CJK) characters count as two. */
function fitWidth(text: string, max: number): string {
  if (Bun.stringWidth(text) <= max) return text;
  if (max <= 0) return "";
  let out = "";
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (Bun.stringWidth(`${out}${segment}…`) > max) break;
    out += segment;
  }
  return `${out}…`;
}

export function createPercentProgress(
  label: string,
  options: { estimatedTotalMs?: number; intervalMs?: number } = {},
): {
  finish(finalLabel: string): void;
  interrupt(writeLine: () => void): void;
  status(line: string): void;
  stop(): void;
} {
  const isTTY = process.stderr.isTTY;

  if (!isTTY) {
    process.stderr.write(`${formatPercentProgress(label, 0)}\n`);
    return {
      finish(finalLabel: string) {
        process.stderr.write(`${formatPercentProgress(finalLabel, 100)}\n`);
      },
      interrupt(writeLine: () => void) {
        writeLine();
      },
      status(line: string) {
        process.stderr.write(`${line}\n`);
      },
      stop() {},
    };
  }

  const intervalMs = options.intervalMs ?? 250;
  const estimatedTotalMs = options.estimatedTotalMs ?? DEFAULT_ESTIMATED_PROGRESS_MS;
  const startedAt = performance.now();
  let painted = false;
  let timer: Timer | undefined;
  let stopped = false;
  let firstRender = true;
  let statusText = "";

  const render = () => {
    if (stopped) return;
    const percent = firstRender ? 0 : estimatePercent(performance.now() - startedAt, estimatedTotalMs);
    firstRender = false;
    const rest = formatPercentProgress("", percent) + (statusText ? `  ${statusText}` : "");
    // A row wider than the terminal wraps, and `\r` then repaints only its last part; the file name gives way first.
    const columns = process.stderr.columns;
    const name = columns ? fitWidth(label, columns - 1 - Bun.stringWidth(rest)) : label;
    const line = columns ? fitWidth(name + rest, columns - 1) : name + rest;
    painted = true;
    process.stderr.write(`\r${line}${ERASE_TO_EOL}`);
  };

  const clearLine = (stopTimer: boolean) => {
    if (stopTimer) stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    if (painted) {
      process.stderr.write(`\r${ERASE_TO_EOL}`);
      painted = false;
    }
  };

  render();
  timer = setInterval(render, intervalMs);

  return {
    finish(finalLabel: string) {
      clearLine(true);
      process.stderr.write(`${formatPercentProgress(finalLabel, 100)}\n`);
    },
    interrupt(writeLine: () => void) {
      if (stopped) {
        writeLine();
        return;
      }
      clearLine(false);
      writeLine();
      render();
      timer = setInterval(render, intervalMs);
    },
    status(line: string) {
      if (stopped) {
        process.stderr.write(`${line}\n`);
        return;
      }
      statusText = line;
      render();
    },
    stop() {
      clearLine(true);
    },
  };
}

/**
 * A status line the caller drives from engine events, replacing the `\r` row the engine painted
 * itself before protocol 4 (#1181): it repaints in place on a terminal and stays silent otherwise,
 * so a redirected install keeps the parseable discrete lines and gains no per-percent noise.
 */
export function createLiveStatus(): { update(line: string): void; clear(): void } {
  const isTTY = process.stderr.isTTY && !log.quietEnabled;
  let painted = false;
  const erase = () => {
    if (!painted) return;
    process.stderr.write(`\r${ERASE_TO_EOL}`);
    painted = false;
  };
  // Ctrl-C exits through `process.exit` without unwinding the spawn's `finally` (src/process-tree.ts),
  // so without this the painted row survives into the shell prompt.
  const onExit = () => erase();
  return {
    update(line: string) {
      if (!isTTY) return;
      if (!painted) process.once("exit", onExit);
      process.stderr.write(`\r${line}${ERASE_TO_EOL}`);
      painted = true;
    },
    clear() {
      if (!painted) return;
      erase();
      process.removeListener("exit", onExit);
    },
  };
}

type SinkWrite = ReturnType<Bun.FileSink["write"]>;

/**
 * Waits for the sink whenever a write did not complete inline.
 *
 * Bun's FileSink reports a pending write as a Promise and backpressure as the negative
 * sentinel `-(bytes + 1)`; discarding either buffers the whole download in memory instead
 * of throttling to disk speed, which for the engine is ~63 MB (#669). Exported for the test —
 * the sentinel is not reproducible on demand.
 */
export async function applyBackpressure(writer: Pick<Bun.FileSink, "flush">, written: SinkWrite): Promise<void> {
  if (typeof written !== "number") {
    await written;
    return;
  }
  if (written < 0) await writer.flush();
}

/**
 * Age threshold and platform gate mirror `rust/src/models/download.rs::cleanup_orphan_staging`: a
 * concurrent installer's staging file keeps a fresh mtime while bytes stream into it, and
 * Windows leaves last-write time stale while a handle is open, so an in-flight download
 * there could not be told apart from an orphan.
 */
const STALE_STAGING_MS = 24 * 60 * 60 * 1000;

export function stagingPrefix(destPath: string): string {
  return `${destPath}.part.`;
}

/** A Ctrl-C kills the process before any cleanup runs, so last run's staging file is swept by the next one (#770). */
export function sweepStagingFiles(destPath: string, maxAgeMs = STALE_STAGING_MS): void {
  if (process.platform === "win32") return;
  const dir = dirname(destPath);
  const prefix = basename(stagingPrefix(destPath));
  const cutoffMs = Date.now() - maxAgeMs;

  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    log.debug(`Could not scan ${dir} for orphaned download staging: ${errorMessage(err)}`);
    return;
  }

  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const path = join(dir, name);
    try {
      if (statSync(path).mtimeMs > cutoffMs) continue;
      rmSync(path, { force: true });
      log.debug(`Cleaned up orphaned download staging: ${name}`);
    } catch (err) {
      log.debug(`Could not sweep orphaned download staging ${name}: ${errorMessage(err)}`);
    }
  }
}

/** Windows refuses `rename` onto a destination another handle still holds; POSIX overwrites. */
export function publishStaging(stagingPath: string, destPath: string): void {
  try {
    renameSync(stagingPath, destPath);
  } catch (err) {
    if (process.platform !== "win32") throw err;
    copyFileSync(stagingPath, destPath);
    rmSync(stagingPath, { force: true });
  }
}

/** The pid alone would collide between two concurrent calls in one process, which then share a staging file. */
let stagingSeq = 0;

/**
 * Downloads into a sibling `.part.<pid>.<n>` file and renames it into place, so an
 * interrupted download can never leave a truncated binary at `destPath` (#770). Mirrors the
 * staging `rust/src/models/download.rs::write_verified` already does for model files. Staging beside
 * the destination keeps the rename within one filesystem, where it is atomic.
 */
export async function streamResponseToFile(res: Response, destPath: string, label: string): Promise<number> {
  const { stagingPath, bytes } = await streamResponseToStaging(res, destPath, label);
  try {
    publishStaging(stagingPath, destPath);
  } catch (err) {
    rmSync(stagingPath, { force: true });
    throw err;
  }
  return bytes;
}

/** The first half of `streamResponseToFile`, for a caller that decides later whether the file replaces `destPath`. */
export async function streamResponseToStaging(res: Response, destPath: string, label: string): Promise<{ stagingPath: string; bytes: number }> {
  const emptyResponse = () =>
    new KeshaError("E_MODEL_DOWNLOAD", `Download failed: empty response for ${label}`, {
      hint: "try again; the server may be temporarily unavailable.",
    });
  if (!res.body) throw emptyResponse();

  const totalBytes = Number(res.headers.get("content-length") || 0);
  const progress = createProgressBar(label, totalBytes);

  sweepStagingFiles(destPath);
  const stagingPath = `${stagingPrefix(destPath)}${process.pid}.${stagingSeq++}`;
  const reader = res.body.getReader();
  let bytes = 0;
  try {
    const writer = Bun.file(stagingPath).writer();
    try {
      for (;;) {
        let next: Awaited<ReturnType<typeof reader.read>>;
        try {
          next = await reader.read();
        } catch (err) {
          throw new KeshaError("E_MODEL_DOWNLOAD", `Download of ${label} broke off after ${bytes} bytes: ${errorMessage(err)}`, {
            hint: "check your network connection and try again.",
          });
        }
        if (next.done) break;
        await applyBackpressure(writer, writer.write(next.value));
        bytes += next.value.length;
        progress.update(next.value.length);
      }
    } finally {
      // Must await: an open write handle makes the freshly-downloaded engine unspawnable — EBUSY on Windows, ETXTBSY on Linux.
      await writer.end();
    }
    if (bytes === 0) throw emptyResponse();
  } catch (err) {
    reader.cancel().catch(() => {});
    rmSync(stagingPath, { force: true });
    throw err;
  }

  progress.finish();
  return { stagingPath, bytes };
}

export function createProgressBar(
  label: string,
  totalBytes: number,
): {
  update(downloadedBytes: number): void;
  finish(): void;
} {
  const isTTY = process.stderr.isTTY;

  // A garbage `Content-Length` parses to NaN, which is not `<= 0`, and `NaN === lastPct` never coalesces.
  if (!isTTY || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    const sizeInfo = totalBytes > 0 ? ` (${formatBytes(totalBytes)})` : "";
    log.progress(`Downloading ${label}${sizeInfo}...`);
    return {
      update() {},
      finish() {
        log.progress(`Downloaded ${label} ✓`);
      },
    };
  }

  let current = 0;
  let lastPct = -1;
  return {
    update(downloadedBytes: number) {
      current += downloadedBytes;
      const pct = Math.floor((current / totalBytes) * 100);
      if (pct === lastPct) return;
      lastPct = pct;
      const line = formatProgressBar(label, current, totalBytes);
      process.stderr.write(`\r${line}${ERASE_TO_EOL}`);
    },
    finish() {
      const line = formatProgressBar(label, totalBytes, totalBytes);
      process.stderr.write(`\r${line}${ERASE_TO_EOL}\n`);
    },
  };
}
