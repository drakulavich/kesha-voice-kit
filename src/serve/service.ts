import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { KeshaError } from "../engine/events";

const LABEL = "dev.kesha.serve";
const UNIT = "kesha-serve.service";

function run(tool: string, args: string[], { mayFail = false } = {}): void {
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync([tool, ...args], { stdout: "ignore", stderr: "pipe" });
  } catch (err) {
    if (mayFail) return;
    throw new KeshaError("E_INTERNAL", `${tool} could not start: ${(err as Error).message}`);
  }
  if (proc.exitCode === 0 || mayFail) return;
  const said = proc.stderr?.toString().trim();
  throw new KeshaError("E_INTERNAL", `${tool} ${args[0] === "--user" ? args[1] : args[0]} exited with ${proc.exitCode}${said ? `: ${said}` : ""}`);
}

function launchAgent(home: string): { plist: string; log: string; domain: string } {
  return {
    plist: join(home, "Library/LaunchAgents", `${LABEL}.plist`),
    log: join(home, "Library/Logs/kesha-serve.log"),
    domain: `gui/${process.getuid!()}`,
  };
}

const systemdUnit = (home: string) => join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "systemd/user", UNIT);

/** A compiled kesha (the Linux packages) runs from its own executable; a script install runs Bun on its entry file. */
export function serveProgram(execPath: string, main: string): string[] {
  return main.startsWith("/$bunfs/") || main.startsWith("B:/~BUN/") ? [execPath] : [execPath, main];
}

const PATH_SETTINGS = new Set([
  "XDG_DATA_HOME",
  "KESHA_HOME",
  "KESHA_CACHE_DIR",
  "KESHA_ENGINE_BIN",
  "KESHA_STATS_DB",
  "KESHA_LOG_DIR",
  "KESHA_DIARIZE_MODEL_PATH",
]);

/** The KESHA_* settings of this shell and XDG_DATA_HOME, which places serve.sock on Linux, which a login service would not otherwise see; a relative path becomes absolute, since the service runs in the home directory. */
const serviceEnvironment = (env: Record<string, string | undefined>) =>
  Object.entries(env)
    .filter((entry): entry is [string, string] => (entry[0].startsWith("KESHA_") || entry[0] === "XDG_DATA_HOME") && entry[1] !== undefined)
    .map(([key, value]): [string, string] => [key, PATH_SETTINGS.has(key) && value !== "" ? resolve(value) : value]);

/** systemd reads `%` as a specifier and `\\` and `"` as quoting even inside double quotes; a raw line break would start a new directive. */
export const quoteSystemd = (text: string) =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;

/** The file can carry KESHA_MODEL_MIRROR, which may hold credentials: a private file replaces the old one, which may be readable by others, in one rename. */
function writePrivate(path: string, text: string): void {
  const next = `${path}.${process.pid}.tmp`;
  rmSync(next, { force: true });
  writeFileSync(next, text, { mode: 0o600, flag: "wx" });
  renameSync(next, path);
}

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function unsupported(): never {
  throw new KeshaError("E_UNSUPPORTED_PLATFORM", `kesha serve --install supports macOS and Linux, not ${process.platform}`, {
    hint: "run kesha serve in a terminal you keep open",
  });
}

/** Writes and starts a per-user login service that runs `kesha serve --port <port> [--keep-alive <keepAlive>]` and restarts it when it exits. */
export function installService(port: number, keepAlive?: string): void {
  const home = homedir();
  const url = `http://127.0.0.1:${port}/v1`;
  const command = [
    ...serveProgram(process.execPath, Bun.main),
    "serve",
    "--port",
    String(port),
    ...(keepAlive === undefined ? [] : ["--keep-alive", keepAlive]),
  ];
  const env = serviceEnvironment(process.env);
  if (process.platform === "darwin") {
    const { plist, log, domain } = launchAgent(home);
    const args = command.map((arg) => `<string>${escapeXml(arg)}</string>`).join("");
    mkdirSync(dirname(plist), { recursive: true });
    mkdirSync(dirname(log), { recursive: true });
    writePrivate(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args}</array>
${env.length > 0 ? `  <key>EnvironmentVariables</key>\n  <dict>${env.map(([k, v]) => `<key>${k}</key><string>${escapeXml(v)}</string>`).join("")}</dict>\n` : ""}  <key>WorkingDirectory</key><string>${escapeXml(home)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>${escapeXml(log)}</string>
</dict>
</plist>
`,
    );
    run("launchctl", ["bootout", `${domain}/${LABEL}`], { mayFail: true });
    run("launchctl", ["bootstrap", domain, plist]);
    process.stderr.write(`kesha serve: installed ${LABEL}, starting on ${url}; log: ${log}\n`);
    return;
  }
  if (process.platform === "linux") {
    const unit = systemdUnit(home);
    mkdirSync(dirname(unit), { recursive: true });
    writePrivate(
      unit,
      `[Unit]
Description=Kesha local transcription server

[Service]
ExecStart=${command.map(quoteSystemd).join(" ")}
${env.map(([k, v]) => `Environment=${quoteSystemd(`${k}=${v}`)}\n`).join("")}WorkingDirectory=${home.replace(/%/g, "%%")}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`,
    );
    run("systemctl", ["--user", "daemon-reload"]);
    run("systemctl", ["--user", "enable", UNIT]);
    run("systemctl", ["--user", "restart", UNIT]);
    process.stderr.write(`kesha serve: installed ${UNIT}, starting on ${url}; log: journalctl --user -u kesha-serve\n`);
    return;
  }
  unsupported();
}

/** Stops and removes the service {@link installService} wrote; a service that is not there is no error. */
export function uninstallService(): void {
  const home = homedir();
  if (process.platform === "darwin") {
    const { plist, domain } = launchAgent(home);
    run("launchctl", ["bootout", `${domain}/${LABEL}`], { mayFail: true });
    rmSync(plist, { force: true });
    process.stderr.write(`kesha serve: removed ${LABEL}\n`);
    return;
  }
  if (process.platform === "linux") {
    const unit = systemdUnit(home);
    run("systemctl", ["--user", "disable", "--now", UNIT], { mayFail: true });
    rmSync(unit, { force: true });
    run("systemctl", ["--user", "daemon-reload"]);
    process.stderr.write(`kesha serve: removed ${UNIT}\n`);
    return;
  }
  unsupported();
}
