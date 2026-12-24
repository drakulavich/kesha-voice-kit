import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { quoteSystemd, serveProgram } from "../../src/serve/service";
import { describeJson } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";
import { writeExecutable } from "../helpers/executable";

const REPO = join(import.meta.dir, "../..");
const ENTRY = join(REPO, "src/cli-entry.ts");
const UID = process.getuid?.() ?? 0;
const PLIST = "Library/LaunchAgents/dev.kesha.serve.plist";
const UNIT = ".config/systemd/user/kesha-serve.service";

/** A home with fake launchctl and systemctl that log their arguments, one call per line; {@link refuse} makes one subcommand fail. */
function fakeHome(): string {
  const home = tempDir(process.platform === "win32" ? "kesha-serve-install-" : "kesha-serve & <install>-");
  const bin = join(home, "bin");
  mkdirSync(bin);
  for (const tool of ["launchctl", "systemctl"]) {
    const script = join(bin, tool);
    writeExecutable(
      script,
      `#!/bin/sh\necho "${tool} $*" >> "${home}/calls.log"\n` +
        `if [ -f "${home}/${tool}.refuse" ]; then read word code < "${home}/${tool}.refuse"; ` +
        `case " $* " in *" $word "*) echo "${tool} refused" >&2; exit "$code";; esac; fi\n`,
    );
  }
  return home;
}

const refuse = (home: string, tool: string, subcommand: string, exitCode: number) => writeFileSync(join(home, `${tool}.refuse`), `${subcommand} ${exitCode}\n`);

const SHELL_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("KESHA_") && key !== "XDG_CONFIG_HOME" && key !== "XDG_DATA_HOME"),
);

function kesha(home: string, args: string[], env: Record<string, string> = {}, cwd = home) {
  const proc = Bun.spawnSync([process.execPath, "run", ENTRY, "serve", ...args], {
    cwd,
    env: { ...SHELL_ENV, HOME: home, PATH: `${join(home, "bin")}${delimiter}${process.env.PATH}`, NO_COLOR: "1", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

const calls = (home: string) => (existsSync(join(home, "calls.log")) ? readFileSync(join(home, "calls.log"), "utf8").trim().split("\n") : []);

describe("serveProgram", () => {
  test("a script install runs Bun on its entry file", () => {
    expect(serveProgram("/home/a/.bun/bin/bun", "/home/a/.bun/install/global/node_modules/kesha/src/cli-entry.ts")).toEqual([
      "/home/a/.bun/bin/bun",
      "/home/a/.bun/install/global/node_modules/kesha/src/cli-entry.ts",
    ]);
  });
  test("a compiled kesha runs its own executable, with no entry file argument", () => {
    expect(serveProgram("/usr/bin/kesha", "/$bunfs/root/kesha")).toEqual(["/usr/bin/kesha"]);
  });
});

test.if(process.platform === "darwin")("macOS: --uninstall ignores an invalid KESHA_KEEP_ALIVE", () => {
  const home = fakeHome();
  expect(kesha(home, ["--install"]).exitCode).toBe(0);
  expect(kesha(home, ["--uninstall"], { KESHA_KEEP_ALIVE: "soon" }).exitCode).toBe(0);
  expect(existsSync(join(home, PLIST))).toBe(false);
});

describe("quoteSystemd", () => {
  test("a line break stays inside the value instead of starting a directive", () => {
    expect(quoteSystemd("1\nExecStartPost=/tmp/x\r")).toBe('"1\\nExecStartPost=/tmp/x\\r"');
  });
});

const xml = (text: string) => text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");

describe("kesha serve --install", () => {
  test("--install with --uninstall is refused", () => {
    const home = fakeHome();
    const run = kesha(home, ["--install", "--uninstall"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toContain("error [E_INVALID_ARG]: --install and --uninstall");
    expect(calls(home)).toEqual([]);
  });

  test("--install with an unknown model in KESHA_ASR is refused before anything is installed", () => {
    const home = fakeHome();
    const run = kesha(home, ["--install"], { KESHA_ASR: "whisper" });
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toContain('error [E_INVALID_ARG]: KESHA_ASR "whisper"');
    expect(calls(home)).toEqual([]);
  });

  test("--install --port 0 is refused: the service needs a port that stays the same", () => {
    const home = fakeHome();
    const run = kesha(home, ["--install", "--port", "0"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toContain("error [E_INVALID_ARG]: --install needs a fixed --port");
    expect(calls(home)).toEqual([]);
  });

  test.if(process.platform === "darwin")("macOS: a first --install --port 9951, with no agent loaded, writes the agent and loads it", () => {
    const home = fakeHome();
    refuse(home, "launchctl", "bootout", 3);
    const run = kesha(home, ["--install", "--port", "9951"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("");
    const plist = readFileSync(join(home, PLIST), "utf8");
    expect(plist).toContain(
      `<array><string>${process.execPath}</string><string>${ENTRY}</string><string>serve</string><string>--port</string><string>9951</string></array>`,
    );
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(statSync(join(home, PLIST)).mode & 0o777).toBe(0o600);
    expect(plist).not.toContain("EnvironmentVariables");
    expect(plist).toContain("<key>KeepAlive</key><true/>");
    expect(plist).toContain(
      `<key>StandardErrorPath</key><string>${join(home, "Library/Logs/kesha-serve.log").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")}</string>`,
    );
    expect(calls(home)).toEqual([`launchctl bootout gui/${UID}/dev.kesha.serve`, `launchctl bootstrap gui/${UID} ${join(home, PLIST)}`]);
    expect(run.stderr).toContain(
      `kesha serve: installed dev.kesha.serve, starting on http://127.0.0.1:9951/v1; log: ${join(home, "Library/Logs/kesha-serve.log")}`,
    );
  });

  test.if(process.platform === "darwin")(
    "macOS: a reinstall over a world-readable agent replaces it owner-only, keeping this shell's KESHA_ settings with relative paths made absolute, run in the home directory",
    () => {
      const home = fakeHome();
      const work = join(home, "checkout");
      mkdirSync(work);
      mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
      writeFileSync(join(home, PLIST), "old", { mode: 0o644 });
      const old = statSync(join(home, PLIST)).ino;
      const run = kesha(home, ["--install"], { KESHA_CACHE_DIR: "models", KESHA_DEBUG: "1" }, work);
      expect(run.exitCode).toBe(0);
      const plist = readFileSync(join(home, PLIST), "utf8");
      expect(plist).toContain(
        `<key>EnvironmentVariables</key>\n  <dict><key>KESHA_CACHE_DIR</key><string>${xml(join(realpathSync(work), "models"))}</string><key>KESHA_DEBUG</key><string>1</string></dict>`,
      );
      expect(plist).toContain(`<key>WorkingDirectory</key><string>${xml(home)}</string>`);
      expect(statSync(join(home, PLIST)).mode & 0o777).toBe(0o600);
      expect(statSync(join(home, PLIST)).ino).not.toBe(old);
      expect(readdirSync(join(home, "Library/LaunchAgents"))).toEqual(["dev.kesha.serve.plist"]);
    },
  );

  test.if(process.platform === "darwin")("macOS: --uninstall unloads the agent and removes its file", () => {
    const home = fakeHome();
    expect(kesha(home, ["--install"]).exitCode).toBe(0);
    const run = kesha(home, ["--uninstall"]);
    expect(run.exitCode).toBe(0);
    expect(existsSync(join(home, PLIST))).toBe(false);
    expect(calls(home).slice(2)).toEqual([`launchctl bootout gui/${UID}/dev.kesha.serve`]);
    expect(run.stderr).toContain("kesha serve: removed dev.kesha.serve");
  });

  test.if(process.platform === "darwin")("macOS: --uninstall with no agent loaded still succeeds", () => {
    const home = fakeHome();
    refuse(home, "launchctl", "bootout", 3);
    const run = kesha(home, ["--uninstall"]);
    expect(run.exitCode).toBe(0);
    expect(calls(home)).toEqual([`launchctl bootout gui/${UID}/dev.kesha.serve`]);
    expect(run.stderr).toContain("kesha serve: removed dev.kesha.serve");
  });

  test.if(process.platform === "darwin")("macOS: with no launchctl on PATH, --uninstall still succeeds and --install fails naming it", () => {
    const home = fakeHome();
    const none = { PATH: join(home, "empty") };
    expect(kesha(home, ["--uninstall"], none).exitCode).toBe(0);
    const run = kesha(home, ["--install"], none);
    expect(run.exitCode).toBe(4);
    expect(run.stderr).toContain("error [E_INTERNAL]: launchctl could not start");
  });

  test.if(process.platform === "darwin")("macOS: launchctl refusing bootstrap fails the install with its message", () => {
    const home = fakeHome();
    refuse(home, "launchctl", "bootstrap", 5);
    const run = kesha(home, ["--install"]);
    expect(run.exitCode).toBe(4);
    expect(run.stderr).toContain("error [E_INTERNAL]: launchctl bootstrap exited with 5: launchctl refused");
  });

  test.if(process.platform === "darwin")("macOS: --install --keep-alive 0 puts the flag in the agent's command", () => {
    const home = fakeHome();
    expect(kesha(home, ["--install", "--port", "9951", "--keep-alive", "0"]).exitCode).toBe(0);
    expect(readFileSync(join(home, PLIST), "utf8")).toContain(
      `<string>serve</string><string>--port</string><string>9951</string><string>--keep-alive</string><string>0</string></array>`,
    );
  });

  test.if(process.platform === "linux")("Linux: --install --keep-alive 0 puts the flag in ExecStart", () => {
    const home = fakeHome();
    expect(kesha(home, ["--install", "--port", "9951", "--keep-alive", "0"]).exitCode).toBe(0);
    expect(readFileSync(join(home, UNIT), "utf8")).toContain(`ExecStart="${process.execPath}" "${ENTRY}" "serve" "--port" "9951" "--keep-alive" "0"\n`);
  });

  test.if(process.platform === "linux")("Linux: --install --port 9951 writes a systemd user unit and starts it", () => {
    const home = fakeHome();
    const run = kesha(home, ["--install", "--port", "9951"]);
    expect(run.exitCode).toBe(0);
    const unit = readFileSync(join(home, UNIT), "utf8");
    expect(unit).toContain(`ExecStart="${process.execPath}" "${ENTRY}" "serve" "--port" "9951"\n`);
    expect(unit).toContain("Restart=always\nRestartSec=5\n");
    expect(statSync(join(home, UNIT)).mode & 0o777).toBe(0o600);
    expect(unit).toContain("WantedBy=default.target\n");
    expect(calls(home)).toEqual([
      "systemctl --user daemon-reload",
      "systemctl --user enable kesha-serve.service",
      "systemctl --user restart kesha-serve.service",
    ]);
    expect(run.stderr).toContain("kesha serve: installed kesha-serve.service, starting on http://127.0.0.1:9951/v1; log: journalctl --user -u kesha-serve");
  });

  test.if(process.platform === "linux")("Linux: the unit goes under XDG_CONFIG_HOME and keeps XDG_DATA_HOME and KESHA_ settings, quoted for systemd", () => {
    const home = fakeHome();
    const config = join(home, "xdg");
    const run = kesha(home, ["--install"], { XDG_CONFIG_HOME: config, XDG_DATA_HOME: "/srv/data", KESHA_CACHE_DIR: "/srv/kesha 100%" });
    expect(run.exitCode).toBe(0);
    const unit = readFileSync(join(config, "systemd/user/kesha-serve.service"), "utf8");
    expect(unit).toContain('Environment="KESHA_CACHE_DIR=/srv/kesha 100%%"\n');
    expect(unit).toContain('Environment="XDG_DATA_HOME=/srv/data"\n');
    expect(unit).toContain(`WorkingDirectory=${home}\n`);
    expect(kesha(home, ["--uninstall"], { XDG_CONFIG_HOME: config }).exitCode).toBe(0);
    expect(existsSync(join(config, "systemd/user/kesha-serve.service"))).toBe(false);
  });

  test.if(process.platform === "linux")("Linux: --uninstall stops the unit and removes its file", () => {
    const home = fakeHome();
    expect(kesha(home, ["--install"]).exitCode).toBe(0);
    const run = kesha(home, ["--uninstall"]);
    expect(run.exitCode).toBe(0);
    expect(existsSync(join(home, UNIT))).toBe(false);
    expect(calls(home).slice(3)).toEqual(["systemctl --user disable --now kesha-serve.service", "systemctl --user daemon-reload"]);
    expect(run.stderr).toContain("kesha serve: removed kesha-serve.service");
  });

  test.if(process.platform === "linux")("Linux: --uninstall with no unit installed still succeeds", () => {
    const home = fakeHome();
    refuse(home, "systemctl", "disable", 5);
    const run = kesha(home, ["--uninstall"]);
    expect(run.exitCode).toBe(0);
    expect(calls(home)).toEqual(["systemctl --user disable --now kesha-serve.service", "systemctl --user daemon-reload"]);
    expect(run.stderr).toContain("kesha serve: removed kesha-serve.service");
  });

  test.if(process.platform === "linux")("Linux: systemctl refusing the unit fails the install with its message", () => {
    const home = fakeHome();
    refuse(home, "systemctl", "daemon-reload", 1);
    const run = kesha(home, ["--install"]);
    expect(run.exitCode).toBe(4);
    expect(run.stderr).toContain("error [E_INTERNAL]: systemctl daemon-reload exited with 1: systemctl refused");
  });

  test.if(process.platform === "win32")("Windows: --install is not supported", () => {
    const run = kesha(fakeHome(), ["--install"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("error [E_UNSUPPORTED_PLATFORM]: kesha serve --install supports macOS and Linux");
  });
});

describe("kesha serve --install names the speech model when GigaAM is installed (#1848)", () => {
  // `kesha serve --install` supports macOS and Linux only.
  const posixTest = test.if(process.platform !== "win32");
  const MODEL_LINE = "kesha serve: speech model: ";

  function engine(home: string, gigaam: "installed" | "missing"): Record<string, string> {
    const path = join(home, "bin/kesha-engine");
    const asr = {
      models: [
        { name: "cohere", languages: ["ja"], state: "installed" as const },
        { name: "gigaam", languages: ["ru"], state: gigaam },
      ],
    };
    writeExecutable(path, `#!/bin/sh\n[ "$1" = "describe" ] || exit 2\nprintf '%s\\n' '${describeJson({ features: ["transcribe.gigaam"], asr })}'\n`);
    return { KESHA_ENGINE_BIN: path };
  }

  for (const [asr, model] of [
    ["gigaam", "gigaam"],
    ["parakeet", "parakeet"],
    ["", "picked by language"],
    [undefined, "picked by language"],
  ] as const) {
    posixTest(`KESHA_ASR ${asr === undefined ? "unset" : JSON.stringify(asr)}: ${model}, after the line that names the service`, () => {
      const home = fakeHome();
      const run = kesha(home, ["--install"], { ...engine(home, "installed"), ...(asr === undefined ? {} : { KESHA_ASR: asr }) });
      expect(run.exitCode).toBe(0);
      const lines = run.stderr.trimEnd().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toStartWith("kesha serve: installed ");
      expect(lines[1]).toBe(`${MODEL_LINE}${model}`);
    });
  }

  posixTest("without GigaAM there is no model line", () => {
    const home = fakeHome();
    const run = kesha(home, ["--install"], { ...engine(home, "missing"), KESHA_ASR: "gigaam" });
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toStartWith("kesha serve: installed ");
    expect(run.stderr).not.toContain(MODEL_LINE);
  });

  for (const path of ["no-engine", "bin/launchctl/kesha-engine"]) {
    posixTest(`no Engine at ${path}: the service is installed, with no model line`, () => {
      const home = fakeHome();
      const run = kesha(home, ["--install"], { KESHA_ENGINE_BIN: join(home, path) });
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toStartWith("kesha serve: installed ");
      expect(run.stderr).not.toContain(MODEL_LINE);
    });
  }

  posixTest("--quiet leaves out the model line", () => {
    const home = fakeHome();
    const run = kesha(home, ["--install", "--quiet"], engine(home, "installed"));
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toStartWith("kesha serve: installed ");
    expect(run.stderr).not.toContain(MODEL_LINE);
  });

  posixTest("a service that is refused prints only the error", () => {
    const home = fakeHome();
    if (process.platform === "darwin") refuse(home, "launchctl", "bootstrap", 5);
    else refuse(home, "systemctl", "daemon-reload", 1);
    const run = kesha(home, ["--install"], engine(home, "installed"));
    expect(run.exitCode).toBe(4);
    expect(run.stderr).not.toContain(MODEL_LINE);
  });
});
