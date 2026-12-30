import { statSync } from "node:fs";
import type { AsrModel } from "../asr-routing";
import { fileIdentity, getEngineBinPath } from "../engine";
import { type AsrEvent, KeshaError, readEvents } from "../engine/events";
import { engineExitCause, spawnEngineProcess } from "../engine/spawn";
import { errorMessage } from "../error-utils";
import { log } from "../log";
import { abortOnSignal, engineAbortError, registerProcessTree } from "../process-tree";

interface Warning {
  code: string;
  message: string;
}

interface LoopAnswer {
  id: number;
  ok: boolean;
  text?: string;
  asr?: AsrEvent;
  warnings?: Warning[];
  error?: { code: string; message: string; hint?: string };
  loaded?: string[];
}

export interface Answered {
  text: string;
  asr?: AsrEvent;
  warnings: Warning[];
}

/** The Engine's flags for a request that brings none. */
export const uploadFlags = (asr?: AsrModel) => ["--asr", asr ?? "auto"];

export interface Clock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

export interface Ps {
  models: string[];
  memoryBytes: number | null;
  until: "running" | "stopping" | "forever" | number;
}

const EXIT_GRACE_MS = 1_000;

class LoopProcess {
  readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly tree: ReturnType<typeof registerProcessTree>;
  models = new Set<string>();
  readonly exited: Promise<number>;
  private waiting: { id: number; resolve: (a: LoopAnswer) => void; reject: (e: Error) => void } | null = null;
  private nextId = 1;
  private onProgress: (line: string) => void = () => {};

  constructor(
    binPath: string,
    readonly identity: string,
  ) {
    this.proc = spawnEngineProcess(binPath, ["transcribe", "--stdin-loop"], ["pipe", "pipe", "pipe"]);
    this.tree = registerProcessTree(this.proc);
    // Without both sinks readEvents would buffer those lines for the life of the Engine.
    void readEvents(this.proc.stderr as ReadableStream<Uint8Array>, { onProgress: (line) => this.onProgress(line), onWarn: (line) => log.debug(line) });
    this.exited = this.proc.exited.finally(() => this.tree.dispose());
    void this.readAnswers();
    void this.exited.then((code) => {
      const waiting = this.waiting;
      this.waiting = null;
      waiting?.reject(new KeshaError("E_INTERNAL", engineExitCause("transcribe --stdin-loop", code, this.proc.signalCode)));
    });
  }

  private async readAnswers(): Promise<void> {
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of this.proc.stdout as ReadableStream<Uint8Array>) {
      pending += decoder.decode(chunk, { stream: true });
      for (let newline = pending.indexOf("\n"); newline >= 0; newline = pending.indexOf("\n")) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        const waiting = this.waiting;
        this.waiting = null;
        if (!waiting) continue;
        let answer: LoopAnswer | null = null;
        try {
          answer = JSON.parse(line) as LoopAnswer;
        } catch {
          // Not JSON: the check below rejects it.
        }
        if (answer?.id === waiting.id) waiting.resolve(answer);
        else
          waiting.reject(
            new KeshaError(
              "E_ENGINE_PROTOCOL",
              `kesha-engine transcribe --stdin-loop wrote a line that is not the answer to request ${waiting.id}: ${line.slice(0, 200)}`,
            ),
          );
      }
    }
  }

  /** Sends one request; `signal` kills the Engine while the request runs, and is released once it is answered. */
  async ask(args: string[], signal: AbortSignal, onProgress: (line: string) => void): Promise<LoopAnswer> {
    if (signal.aborted) throw engineAbortError();
    this.onProgress = onProgress;
    const id = this.nextId++;
    const answer = new Promise<LoopAnswer>((resolve, reject) => (this.waiting = { id, resolve, reject }));
    const cancel = abortOnSignal(this.tree, signal);
    try {
      void this.stdin(async (sink) => {
        await sink.write(`${JSON.stringify({ id, args })}\n`);
        await sink.flush();
      });
      const result = await answer;
      if (cancel.aborted) throw engineAbortError();
      return result;
    } catch (err) {
      if (cancel.aborted) throw engineAbortError();
      throw err;
    } finally {
      this.onProgress = () => {};
      cancel.dispose();
    }
  }

  /** A dead Engine's pipe throws EPIPE; its exit is what fails the request. */
  private async stdin(use: (sink: Bun.FileSink) => unknown): Promise<void> {
    try {
      await use(this.proc.stdin as Bun.FileSink);
    } catch (err) {
      log.debug(`stdin write failed: ${errorMessage(err)}`);
    }
  }

  async close(): Promise<void> {
    void this.stdin((sink) => sink.end());
    const timer = setTimeout(() => {
      this.tree.terminate("SIGTERM");
      this.tree.forceKillAfterGrace();
    }, EXIT_GRACE_MS);
    await this.exited;
    clearTimeout(timer);
  }

  memoryBytes(): number | null {
    if (process.platform === "win32") return null;
    try {
      const out = Bun.spawnSync(["ps", "-o", "rss=", "-p", String(this.proc.pid)], { stdout: "pipe", stderr: "ignore" });
      const kb = Number(out.stdout.toString().trim());
      return out.exitCode === 0 && Number.isFinite(kb) && kb > 0 ? kb * 1024 : null;
    } catch {
      return null;
    }
  }
}

type State =
  | { kind: "idle"; engine: LoopProcess; keepAlive: { deadline: number; cancel: () => void } | null }
  | { kind: "running" | "closing"; engine: LoopProcess; stopAsked: boolean };

export class ResidentEngine {
  private state: State | null = null;

  constructor(
    private readonly keepAliveMs: number,
    private readonly clock: Clock = systemClock,
    private readonly binPath: () => string = getEngineBinPath,
  ) {}

  private identity(): string {
    const bin = this.binPath();
    return fileIdentity(bin, statSync(bin));
  }

  /** Runs one request; the caller runs one at a time. */
  async transcribe(audioPath: string, signal: AbortSignal, flags: string[] = uploadFlags(), onProgress: (line: string) => void = () => {}): Promise<Answered> {
    const keepAlive = this.state?.kind === "idle" ? this.state.keepAlive : null;
    keepAlive?.cancel();
    const expired = keepAlive !== null && this.clock.now() >= keepAlive.deadline;
    if (this.state && (this.state.kind === "closing" || expired || this.state.engine.identity !== this.identity())) await this.shutdown();
    if (this.state?.kind === "idle") this.state.keepAlive = null;
    if (signal.aborted) throw engineAbortError();
    const engine = this.state?.engine ?? this.spawn();
    this.state = { kind: "running", engine, stopAsked: false };
    try {
      const answer = await engine.ask([...flags, "--", audioPath], signal, onProgress);
      if (answer.loaded) engine.models = new Set(answer.loaded);
      else if (answer.asr) {
        engine.models.add(answer.asr.model);
        if (answer.asr.language) engine.models.add("lang-id");
      }
      if (!answer.ok) {
        const e = answer.error;
        throw new KeshaError(e?.code ?? "E_INTERNAL", e?.message ?? "kesha-engine failed the request", e?.hint ? { hint: e.hint } : {});
      }
      return { text: answer.text ?? "", asr: answer.asr, warnings: answer.warnings ?? [] };
    } catch (err) {
      if (err instanceof KeshaError && (err.code === "E_INTERRUPTED" || err.code === "E_ENGINE_PROTOCOL" || this.engineGone(engine))) await this.shutdown();
      throw err;
    } finally {
      const state = this.state as State | null;
      if (state?.kind !== "idle" && state?.stopAsked) await this.shutdown();
      else if (state?.kind === "running") this.state = { kind: "idle", engine, keepAlive: null };
    }
  }

  private engineGone(engine: LoopProcess): boolean {
    return engine.proc.exitCode !== null || engine.proc.signalCode !== null;
  }

  private spawn(): LoopProcess {
    const engine = new LoopProcess(this.binPath(), this.identity());
    void engine.exited.then(() => {
      if (this.state?.kind !== "idle" || this.state.engine !== engine) return;
      this.state.keepAlive?.cancel();
      this.state = null;
    });
    return engine;
  }

  /** The queue is empty: the keep-alive starts now. */
  idle(): void {
    if (this.state?.kind !== "idle") return;
    if (this.keepAliveMs === 0) return void this.shutdown();
    if (this.keepAliveMs === Infinity) return;
    this.state.keepAlive?.cancel();
    this.state.keepAlive = { deadline: this.clock.now() + this.keepAliveMs, cancel: this.clock.after(this.keepAliveMs, () => void this.shutdown()) };
  }

  stop(): "stopped" | "no model loaded" {
    if (!this.state) return "no model loaded";
    if (this.state.kind === "idle") void this.shutdown();
    else this.state.stopAsked = true;
    return "stopped";
  }

  ps(): Ps | null {
    if (!this.state) return null;
    const { engine } = this.state;
    return { models: [...engine.models], memoryBytes: engine.memoryBytes(), until: this.until(this.state) };
  }

  private until(state: State): Ps["until"] {
    switch (state.kind) {
      case "idle":
        return this.keepAliveMs === Infinity ? "forever" : (state.keepAlive?.deadline ?? this.clock.now());
      case "running":
        return state.stopAsked ? "stopping" : "running";
      case "closing":
        return "stopping";
    }
  }

  /** The Engine stays in `this.state` until it exits, so `ps` shows it and no second one spawns beside it. */
  async shutdown(): Promise<void> {
    if (!this.state) return;
    const { engine } = this.state;
    if (this.state.kind === "idle") this.state.keepAlive?.cancel();
    if (this.state.kind !== "closing") {
      this.state = { kind: "closing", engine, stopAsked: this.state.kind === "running" && this.state.stopAsked };
      void engine.close();
    }
    await engine.exited;
    if (this.state?.engine === engine) this.state = null;
  }
}
