import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wav, writeLoopEngine } from "../helpers/loop-engine";
import { trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import { runInPty } from "../helpers/pty";
import { calls, cliEnv, REPO, runKesha, spawned } from "../helpers/serve";
import { tempDir } from "../helpers/temp-dir";

interface Batch {
  dir: string;
  env: Record<string, string | undefined>;
  files: string[];
}

/** One WAV per tag; `text` is a file that is no audio. */
async function batch(tags: string[], features?: string[]): Promise<Batch> {
  const dir = tempDir("kesha-batch-");
  mkdirSync(join(dir, "cache"));
  const files = tags.map((tag) => join(dir, `${tag}.wav`));
  for (const [i, tag] of tags.entries()) writeFileSync(files[i]!, tag === "text" ? "just some notes" : Buffer.from(await wav(1, tag).arrayBuffer()));
  return { dir, env: cliEnv(dir, { KESHA_ENGINE_BIN: writeLoopEngine(dir, features) }), files };
}

const cold = (dir: string) => calls(dir).filter((line) => line.startsWith("cold "));

async function pidWaitingOn(tag: "hang" | "held", dir: string): Promise<number> {
  for (const end = Date.now() + 5_000; Date.now() < end; await Bun.sleep(25)) {
    const [pid] = spawned(dir);
    if (!pid) continue;
    await waitForPidFile(join(dir, `${pid}.${tag}`));
    return pid;
  }
  throw new Error(`no Engine loop spawned: ${calls(dir).join(", ")}`);
}

/** `kesha <args> | <reader>` through a real shell pipe; `code` is kesha's own. */
async function runPiped(args: string[], reader: string, dir: string, env: Batch["env"]): Promise<{ code: string; out: string; err: string }> {
  const code = join(dir, "code");
  const argv = [process.execPath, "run", join(REPO, "src/cli-entry.ts"), ...args];
  const proc = Bun.spawn(["sh", "-c", `{ "$@"; echo $? > "$CODE"; } | ${reader}`, "sh", ...argv], {
    cwd: REPO,
    env: { ...env, CODE: code },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  return { code: readFileSync(code, "utf8"), out, err };
}

describe.skipIf(process.platform === "win32")("kesha <file> <file>", () => {
  test("one Engine transcribes every file and exits with the batch", async () => {
    const { dir, env, files } = await batch(["one", "two", "three"]);
    const { code, out } = await runKesha(files, env);
    expect({ code, out }).toEqual({
      code: 0,
      out: `=== ${files[0]} ===\nтекст one\n\n=== ${files[1]} ===\nтекст two\n\n=== ${files[2]} ===\nтекст three`,
    });
    const [pid] = spawned(dir);
    expect(calls(dir)).toEqual([`spawn ${pid}`, `req ${pid} one`, `req ${pid} two`, `req ${pid} three`, `exit ${pid}`]);
  });

  test("a file sent with its flags gets them on the shared Engine", async () => {
    const { dir, env, files } = await batch(["flags", "warns"]);
    const { out } = await runKesha(["--json", "--itn", "--vad", "--lang", "ru", ...files], env);
    const [flags, warns] = JSON.parse(out);
    expect(flags).toMatchObject({ text: "--vad --itn --asr auto --lang ru", asr: { model: "gigaam", reason: "audio" } });
    expect(warns.warnings).toEqual(["the audio is quiet"]);
    expect(cold(dir)).toEqual([]);
  });

  test("a file that fails is reported as an Engine of its own reports it, once the shared one has freed its models", async () => {
    const tags = ["one", "text", "three"];
    const shared = await batch(tags);
    const own = await batch(tags, ["transcribe.gigaam"]);
    writeFileSync(join(shared.dir, "linger"), "");
    const run = await runKesha(shared.files, shared.env);
    const oracle = await runKesha(own.files, own.env);
    expect(run.code).toBe(1);
    expect(run.err).toContain("E_BAD_AUDIO");
    expect({ ...run, out: run.out.replaceAll(shared.dir, ""), err: run.err.replaceAll(shared.dir, "") }).toEqual({
      ...oracle,
      out: oracle.out.replaceAll(own.dir, ""),
      err: oracle.err.replaceAll(own.dir, ""),
    });
    const [first, second] = spawned(shared.dir);
    expect(calls(shared.dir)).toEqual([
      `spawn ${first}`,
      `req ${first} one`,
      `exit ${first}`,
      "cold none",
      `spawn ${second}`,
      `req ${second} three`,
      `exit ${second}`,
    ]);
  });

  test("an Engine that dies on one file fails neither that file nor the next", async () => {
    const { dir, env, files } = await batch(["hang", "two"]);
    const running = runKesha(files, env);
    process.kill(await pidWaitingOn("hang", dir), "SIGKILL");
    const { code, out } = await running;
    expect({ code, out }).toEqual({ code: 0, out: `=== ${files[0]} ===\nтекст hang\n\n=== ${files[1]} ===\nтекст two` });
    expect(cold(dir)).toEqual(["cold hang"]);
    expect(spawned(dir)).toHaveLength(2);
  });

  test("Ctrl-C stops the shared Engine and starts no other", async () => {
    const { dir, env, files } = await batch(["hang", "two"]);
    const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), ...files], { cwd: REPO, env, stdout: "ignore", stderr: "pipe" });
    trackPid(proc.pid);
    const err = new Response(proc.stderr).text();
    const pid = await pidWaitingOn("hang", dir);
    proc.kill("SIGINT");
    expect(await proc.exited).toBe(130);
    expect(await waitForPidExit(pid)).toBe(true);
    expect(await err).toContain(`${files[1]}: error [E_INTERRUPTED]: interrupted (SIGINT)`);
    expect(calls(dir)).toEqual([`spawn ${pid}`, `req ${pid} hang`]);
  });

  test.each([
    ["plain text", [], ["", ""], ""],
    ["--format transcript", ["--format", "transcript"], ["[lang: ru, confidence: 0.97]\n", "[lang: ru, confidence: 0.97]\n"], ""],
    ["--verbose", ["--verbose"], ["", ""], "Audio language: ru (confidence: 0.97)\n"],
  ])("%s: a transcript is written before the next file is done", async (_name, flags, trailers, diagnostics) => {
    const { dir, env, files } = await batch(["one", "held"]);
    const [one, held] = files;
    const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), ...flags, ...files], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
    trackPid(proc.pid);
    let out = "";
    let err = "";
    const collected = Promise.all([
      proc.stdout.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: (text) => void (out += text) })),
      proc.stderr.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: (text) => void (err += text) })),
    ]);
    await pidWaitingOn("held", dir);
    const first = `=== ${one} ===\nтекст one\n${trailers[0]}`;
    for (const end = Date.now() + 2_000; Date.now() < end && out !== first;) await Bun.sleep(10);
    expect(out).toBe(first);
    if (diagnostics) expect(err).toContain(`=== ${one} ===\n${diagnostics}`);
    writeFileSync(join(dir, "release"), "");
    expect(await proc.exited).toBe(0);
    await collected;
    expect(out).toBe(`${first}\n=== ${held} ===\nтекст held\n${trailers[1]}`);
    if (diagnostics) expect(err).toContain(`\n\n=== ${held} ===\n${diagnostics}`);
  });

  test("missing files first, in the middle and last leave the blocks and their blank lines alone", async () => {
    const { dir, env, files } = await batch(["one", "two"]);
    const missing = join(dir, "missing.wav");
    const { code, out } = await runKesha([missing, files[0]!, missing, files[1]!, missing], env);
    expect({ code, out }).toEqual({ code: 1, out: `=== ${files[0]} ===\nтекст one\n\n=== ${files[1]} ===\nтекст two` });
  });

  test("the only file of a batch to succeed keeps its header", async () => {
    const { dir, env, files } = await batch(["one"]);
    const { code, out } = await runKesha([...files, join(dir, "missing.wav")], env);
    expect({ code, out }).toEqual({ code: 1, out: `=== ${files[0]} ===\nтекст one` });
  });

  test.each([
    ["plain text", [], (out: string) => out.split("\n")[1]],
    ["--json", ["--json"], (out: string) => JSON.parse(out)[0].text],
  ])("%s: a failed file does not cut the output a slow reader has yet to take", async (_name, flags, textOf) => {
    const { dir, env, files } = await batch(["long"]);
    const { code, out } = await runPiped([...flags, ...files, join(dir, "missing.wav")], "{ sleep 1; cat; }", dir, env);
    expect(code).toBe("1\n");
    expect(out.length).toBeGreaterThan(500_000);
    expect(textOf(out) === "a".repeat(500_000)).toBe(true);
  });

  test("a reader that closes the pipe ends a batch with a failed file quietly, exit 1", async () => {
    const { dir, env, files } = await batch(["long"]);
    const { code, out, err } = await runPiped([...files, join(dir, "missing.wav")], "head -c 3", dir, env);
    expect({ code, out }).toEqual({ code: "1\n", out: "===" });
    expect(err).not.toContain("EPIPE");
  });

  test("on a terminal a transcript starts on a row of its own and the next bar below it", async () => {
    const { env, files } = await batch(["one", "two"]);
    const run = runInPty([process.execPath, "run", join(REPO, "src/cli-entry.ts"), ...files], env);
    expect(await run.exited()).toBe(0);
    expect(run.output()).toContain(`] 100%\r\n=== ${files[0]} ===\r\nтекст one\r\n\rTranscribing `);
    expect(run.output()).toContain(`] 100%\r\n\r\n=== ${files[1]} ===\r\nтекст two\r\n`);
  });

  test("the shared Engine's progress reaches stderr", async () => {
    const { env, files } = await batch(["slow", "two"]);
    expect((await runKesha(files, env)).err).toContain("loading the speech model");
  });

  test.each([
    ["one file", ["one"], undefined, []],
    ["--debug", ["one", "two"], undefined, ["--debug"]],
    ["an Engine without transcribe.stdin_loop", ["one", "two"], ["transcribe.gigaam"], []],
  ] as [string, string[], string[] | undefined, string[]][])("%s: an Engine per file", async (_name, tags, features, flags) => {
    const { dir, env, files } = await batch(tags, features);
    expect((await runKesha([...flags, ...files], env)).code).toBe(0);
    expect(calls(dir)).toEqual(tags.map((tag) => `cold ${tag}`));
  });
});
