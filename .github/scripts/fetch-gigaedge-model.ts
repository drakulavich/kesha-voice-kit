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

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: fetch-gigaedge-model.ts <dir>");
  const pins = gigaedgePins(readFileSync(join(import.meta.dir, "../../rust/src/models/manifest.rs"), "utf8"));
  const target = resolve(dir).replaceAll("\\", "/");
  const config = pins.map(({ file, url }) => `url = "${url}"\noutput = "${target}/${file}"\n`).join("");
  const curl = Bun.spawnSync(["curl", "-fsSL", "--parallel", "--create-dirs", "--retry", "5", "--retry-all-errors", "-K", "-"], {
    stdin: Buffer.from(config),
    stdout: "inherit",
    stderr: "inherit",
  });
  const bad = unverified(target, pins);
  if (bad.length > 0) {
    console.error(`error: ${bad.length} of ${pins.length} files are missing or do not match their pin (curl exit ${curl.exitCode}): ${bad.join(", ")}`);
    process.exit(1);
  }
  console.log(`${pins.length} files of the Russian voice verified in ${target}`);
}
