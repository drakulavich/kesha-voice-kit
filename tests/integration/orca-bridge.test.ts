import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { startOrcaBridge } from "../../scripts/orca-bridge";
import { tempDir } from "../helpers/temp-dir";

const fakeDir = tempDir("kesha-orca-bridge-");
const fakeKesha = join(fakeDir, "kesha.ts");
const seenPath = join(fakeDir, "seen");
await Bun.write(
  fakeKesha,
  `const [flag, wav] = process.argv.slice(2);
const bytes = await Bun.file(wav!).text();
await Bun.write(${JSON.stringify(seenPath)}, wav!);
if (bytes === "broken") { console.error("loading\\n\\u001b[31merror: not audio\\u001b[39m"); process.exit(3); }
console.log(JSON.stringify([{ text: flag + " got " + bytes, lang: "ru", asr: { model: "parakeet", reason: "default" } }]));
`,
);
const logged: string[] = [];
const bridge = startOrcaBridge({ port: 0, command: [process.execPath, fakeKesha], log: (line) => logged.push(line) });
const url = `http://127.0.0.1:${bridge.port}/v1/audio/transcriptions`;

afterAll(() => bridge.stop(true));

function dictate(audio: string): Promise<Response> {
  const form = new FormData();
  form.append("model", "kesha");
  form.append("language", "ru");
  form.append("file", new Blob([audio], { type: "audio/wav" }), "dictation.wav");
  return fetch(url, { method: "POST", body: form });
}

describe("orca bridge", () => {
  test("listens on loopback only", () => {
    expect(bridge.hostname).toBe("127.0.0.1");
  });

  test("removes the recording after a transcription and after a failure", async () => {
    for (const audio of ["hello", "broken"]) {
      await dictate(audio);
      expect(existsSync(dirname(await Bun.file(seenPath).text()))).toBe(false);
    }
  });

  test("answers Orca's upload with Kesha's text and logs the routing without it", async () => {
    logged.length = 0;
    const res = await dictate("hello");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "--json got hello" });
    expect(logged).toEqual(["model=parakeet reason=default lang=ru"]);
  });

  test("passes Kesha's last error line to Orca without its colour codes", async () => {
    const res = await dictate("broken");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { message: "error: not audio" } });
  });

  test("refuses a browser upload before starting Kesha", async () => {
    await Bun.write(seenPath, "");
    const form = new FormData();
    form.append("file", new Blob(["hello"], { type: "audio/wav" }), "dictation.wav");
    const res = await fetch(url, { method: "POST", body: form, headers: { Origin: "https://example.com" } });
    expect(res.status).toBe(403);
    expect(await Bun.file(seenPath).text()).toBe("");
  });

  test("refuses an upload without a file", async () => {
    const res = await fetch(url, { method: "POST", body: new FormData() });
    expect(res.status).toBe(400);
    const notAForm = await fetch(url, { method: "POST", body: "not-a-form" });
    expect(notAForm.status).toBe(400);
  });

  test("answers 404 to a wrong base URL, which Orca reports when saving", async () => {
    const res = await fetch(`http://127.0.0.1:${bridge.port}/nothing/audio/transcriptions`, { method: "POST" });
    expect(res.status).toBe(404);
  });
});
