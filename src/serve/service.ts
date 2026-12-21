import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { KeshaError } from "../engine/events";

const LABEL = "dev.kesha.serve";
const UNIT = "kesha-serve.service";

function run(tool: string, args: string[], { mayFail = false } = {}): void {
  const proc = Bun.spawnSync([tool, ...args], { stdout: "ignore", stderr: "pipe" });
  if (proc.exitCode === 0 || mayFail) return;
  const said = proc.stderr.toString().trim();
  throw new KeshaError("E_INTERNAL", `${tool} ${args[0] === "--user" ? args[1] : args[0]} exited with ${proc.exitCode}${said ? `: ${said}` : ""}`);
}

function launchAgent(home: string): { plist: string; log: string; domain: string } {
  return {
    plist: join(home, "Library/LaunchAgents", `${LABEL}.plist`),
    log: join(home, "Library/Logs/kesha-serve.log"),
    domain: `gui/${process.getuid!()}`,
  };
}

const systemdUnit = (home: string) => join(home, ".config/systemd/user", UNIT);

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function unsupported(): never {
  throw new KeshaError("E_UNSUPPORTED_PLATFORM", `kesha serve --install supports macOS and Linux, not ${process.platform}`, {
    hint: "run kesha serve in a terminal you keep open",
  });
}

/** Writes and starts a per-user login service that runs `kesha serve --port <port>` and restarts it when it exits. */
export function installService(port: number): void {
  const home = homedir();
  const url = `http://127.0.0.1:${port}/v1`;
  if (process.platform === "darwin") {
    const { plist, log, domain } = launchAgent(home);
    const args = [process.execPath, Bun.main, "serve", "--port", String(port)].map((arg) => `<string>${escapeXml(arg)}</string>`).join("");
    mkdirSync(dirname(plist), { recursive: true });
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>${escapeXml(log)}</string>
</dict>
</plist>
`,
    );
    run("launchctl", ["bootout", `${domain}/${LABEL}`], { mayFail: true });
    run("launchctl", ["bootstrap", domain, plist]);
    process.stderr.write(`kesha serve: installed ${LABEL}, listening on ${url}; log: ${log}\n`);
    return;
  }
  if (process.platform === "linux") {
    const unit = systemdUnit(home);
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(
      unit,
      `[Unit]
Description=Kesha local transcription server

[Service]
ExecStart="${process.execPath}" "${Bun.main}" serve --port ${port}
Restart=always

[Install]
WantedBy=default.target
`,
    );
    run("systemctl", ["--user", "daemon-reload"]);
    run("systemctl", ["--user", "enable", UNIT]);
    run("systemctl", ["--user", "restart", UNIT]);
    process.stderr.write(`kesha serve: installed ${UNIT}, listening on ${url}; log: journalctl --user -u kesha-serve\n`);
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
