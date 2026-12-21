import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startOrcaBridge } from "../../scripts/orca-bridge";
import { tempDir } from "../helpers/temp-dir";

const fakeKesha = join(tempDir("kesha-orca-bridge-"), "kesha.ts");
await Bun.write(
  fakeKesha,
  `const [flag, wav] = process.argv.slice(2);
const bytes = await Bun.file(wav!).text();
if (bytes === "broken") { console.error("loading\\nerror: not audio"); process.exit(3); }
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
  test("answers Orca's upload with Kesha's text and logs the routing without it", async () => {
    const res = await dictate("hello");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "--json got hello" });
    expect(logged).toEqual(["model=parakeet reason=default lang=ru"]);
  });

  test("passes Kesha's last error line to Orca", async () => {
    const res = await dictate("broken");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { message: "error: not audio" } });
  });

  test("refuses an upload without a file", async () => {
    const res = await fetch(url, { method: "POST", body: new FormData() });
    expect(res.status).toBe(400);
  });

  test("answers 404 to a wrong base URL, which Orca reports when saving", async () => {
    const res = await fetch(`http://127.0.0.1:${bridge.port}/nothing/audio/transcriptions`, { method: "POST" });
    expect(res.status).toBe(404);
  });
});
