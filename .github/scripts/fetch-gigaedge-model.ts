#!/usr/bin/env bun
/**
 * Downloads the Russian voice for the model-gated Rust tests and refuses any file that does not match its pin.
 * The pins are read out of manifest.rs, so the lanes always test the files `kesha install --tts ru` installs.
 *
 * Usage: bun .github/scripts/fetch-gigaedge-model.ts <dir>   (the tests read it as GIGAEDGE_MODEL_DIR)
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Pin {
  file: string;
  url: string;
  sha256: string;
}

export function gigaedgePins(manifest: string): Pin[] {
  const base = /"(https:\/\/huggingface\.co\/[^"]+\/gigaedge-tts-ru\/resolve\/[0-9a-f]{40}\/)"/.exec(manifest)?.[1];
  const files = [...manifest.matchAll(/gigaedge_file!\(\s*"([^"]+)",\s*"([0-9a-f]{64})"/g)];
  if (!base || files.length === 0) throw new Error("no GigaEdge files found in manifest.rs; did its source change shape?");
  return files.map(([, file, sha256]) => ({ file: file!, url: `${base}${file}`, sha256: sha256! }));
}

export function unverified(dir: string, pins: Pin[]): string[] {
  return pins
    .filter(({ file, sha256 }) => {
      const path = join(dir, file);
      return !existsSync(path) || createHash("sha256").update(readFileSync(path)).digest("hex") !== sha256;
    })
    .map(({ file }) => file);
}

/** Seconds a 429's `RateLimit: "resolvers";r=0;t=<seconds>` asks to wait. */
export function rateLimitWait(reply: string): number | undefined {
  const t = /^429 .*;\s*t=(\d+)/.exec(reply)?.[1];
  return t === undefined ? undefined : Number(t);
}

interface FetchOptions {
  token: string | undefined;
  retries: number;
  sleep: (ms: number) => Promise<void>;
}

/** Fetches the pins into target and returns the files still missing or off their pin. */
export async function fetchPins(dir: string, pins: Pin[], { token, retries, sleep }: FetchOptions): Promise<string[]> {
  const target = dir.replaceAll("\\", "/");
  // The token reaches curl on stdin, never argv; curl drops a custom Authorization header on a redirect to another host.
  const auth = token ? `header = "Authorization: Bearer ${token}"\n` : "";
  let left = pins.map(({ file }) => file);
  // One budget for the whole run: three 300 s waits would outlast the job's timeout.
  let budget = 300;
  for (let attempt = 1; ; attempt++) {
    const config =
      auth +
      pins
        .filter(({ file }) => left.includes(file))
        .map(({ file, url }) => `url = "${url}"\noutput = "${target}/${file}"\n`)
        .join("");
    const curl = Bun.spawn(
      ["curl", "-fsSL", "--parallel", "--create-dirs", "--retry", String(retries), "--retry-all-errors", "-w", "%{http_code} %header{ratelimit}\\n", "-K", "-"],
      { stdin: new Blob([config]), stdout: "pipe", stderr: "inherit" },
    );
    const replies = (await new Response(curl.stdout).text()).split("\n");
    await curl.exited;
    left = unverified(target, pins);
    const waits = replies.map(rateLimitWait).filter((t) => t !== undefined);
    if (left.length === 0 || waits.length === 0 || budget === 0 || attempt === 3) return left;
    const wait = Math.min(Math.max(...waits), budget);
    budget -= wait;
    console.error(`Hugging Face rate limit: waiting ${wait} s before attempt ${attempt + 1}`);
    await sleep(wait * 1000);
  }
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: fetch-gigaedge-model.ts <dir>");
  const pins = gigaedgePins(readFileSync(join(import.meta.dir, "../../rust/src/models/manifest.rs"), "utf8"));
  const target = resolve(dir);
  const bad = await fetchPins(target, pins, { token: process.env.HF_TOKEN, retries: 5, sleep: Bun.sleep });
  if (bad.length > 0) {
    console.error(`error: ${bad.length} of ${pins.length} files are missing or do not match their pin: ${bad.join(", ")}`);
    process.exit(1);
  }
  console.log(`${pins.length} files of the Russian voice verified in ${target}`);
}
