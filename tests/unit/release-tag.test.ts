import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createStableTag, parseArgs, type CommandResult, type CommandRunner } from "../../scripts/release-tag";

const target = "a".repeat(40);
const tagObject = "b".repeat(40);
const tag = "v1.30.0";
const dogfoodItems = readFileSync("docs/dogfood.md", "utf8").match(/^- \[ \] .*/gm)!;
const ticked = dogfoodItems.map((item) => item.replace("- [ ]", "- [X]")).join("\n");
const notes = `## Release\n\n- safer tagging\n\n## Dogfood\n\n${ticked}\n\n## Follow-ups\n\n- [ ] not part of the dogfood run\n`;

const success = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });

function fakeRunner(failPush = false): { runner: CommandRunner; calls: string[][]; annotations: string[] } {
  const calls: string[][] = [];
  const annotations: string[] = [];
  const runner: CommandRunner = async (argv, input) => {
    calls.push(argv);
    const command = argv.join(" ");
    if (command === "git fetch origin main") return success();
    if (command === "git rev-parse origin/main") return success(`${target}\n`);
    if (command === "git status --porcelain") return success();
    if (command === `gh api repos/drakulavich/kesha-voice-kit/git/ref/tags/${tag}`) {
      const reads = calls.filter((call) => call.join(" ") === command).length;
      return reads === 1
        ? { code: 1, stdout: "", stderr: "HTTP 404: Not Found" }
        : success(JSON.stringify({ ref: `refs/tags/${tag}`, object: { type: "tag", sha: tagObject } }));
    }
    if (command === `git show-ref --verify --quiet refs/tags/${tag}`) return { code: 1, stdout: "", stderr: "" };
    if (command === "git config user.name") return success("Release Maintainer\n");
    if (command === "git config user.email") return success("release@example.com\n");
    if (command.startsWith("git tag -a")) {
      annotations.push(input ?? "");
      return success();
    }
    if (command === `git push origin refs/tags/${tag}`) return failPush ? { code: 1, stdout: "", stderr: "timeout" } : success();
    if (command === "gh api --method POST repos/drakulavich/kesha-voice-kit/git/tags --input -") {
      annotations.push(JSON.parse(input ?? "{}").message);
      return success(JSON.stringify({ sha: tagObject }));
    }
    if (command.startsWith("gh api --method POST repos/drakulavich/kesha-voice-kit/git/refs ")) return success();
    if (command === `gh api repos/drakulavich/kesha-voice-kit/git/tags/${tagObject}`) {
      return success(
        JSON.stringify({
          tag,
          message: annotations.at(-1),
          object: { type: "commit", sha: target },
          tagger: { name: "Release Maintainer", email: "release@example.com" },
        }),
      );
    }
    if (command.includes("gh run list") && command.includes("release.yml")) {
      return success(JSON.stringify([{ headSha: target, event: "push" }]));
    }
    throw new Error(`unexpected command: ${command}`);
  };
  return { runner, calls, annotations };
}

describe("release tag helper", () => {
  test("accepts only a stable tag, notes file, and explicit mode", () => {
    expect(parseArgs(["--tag", tag, "--notes", "notes.md"])).toEqual({ tag, notesPath: "notes.md", mode: "push" });
    expect(parseArgs(["--tag", tag, "--notes", "notes.md", "--mode", "api"]).mode).toBe("api");
    expect(() => parseArgs(["--tag", "v1.30.0-beta.1", "--notes", "notes.md"])).toThrow("stable vX.Y.Z");
  });

  test("uses the ordinary annotated git push path and verifies the remote object and workflow", async () => {
    const { runner, calls } = fakeRunner();

    await createStableTag({ tag, notesPath: "notes.md", mode: "push" }, notes, runner);

    expect(calls.some((call) => call.join(" ") === `git tag -a ${tag} ${target} --cleanup=verbatim -F -`)).toBe(true);
    expect(calls.some((call) => call.join(" ") === `git push origin refs/tags/${tag}`)).toBe(true);
    expect(calls.some((call) => call.includes("repos/drakulavich/kesha-voice-kit/git/tags"))).toBe(false);
  });

  // release.yml refuses a stable dispatch, so the API path relies on the tag ref's own push event.
  test("uses the documented two-step GitHub API fallback and waits for the tag's push-triggered release run", async () => {
    const { runner, calls } = fakeRunner();

    await createStableTag({ tag, notesPath: "notes.md", mode: "api" }, notes, runner);

    expect(calls.some((call) => call.join(" ") === "gh api --method POST repos/drakulavich/kesha-voice-kit/git/tags --input -")).toBe(true);
    expect(
      calls.some((call) => call.join(" ") === `gh api --method POST repos/drakulavich/kesha-voice-kit/git/refs -f ref=refs/tags/${tag} -f sha=${tagObject}`),
    ).toBe(true);
    expect(calls.some((call) => call.join(" ").startsWith("gh workflow run"))).toBe(false);
    expect(calls.some((call) => call.join(" ").includes("run list") && call.includes("release.yml"))).toBe(true);
  });

  test("does not switch to the API path after an uncertain push failure", async () => {
    const { runner, calls } = fakeRunner(true);

    await expect(createStableTag({ tag, notesPath: "notes.md", mode: "push" }, notes, runner)).rejects.toThrow("remote state is uncertain");
    expect(calls.some((call) => call.join(" ") === "gh api --method POST repos/drakulavich/kesha-voice-kit/git/tags --input -")).toBe(false);
  });

  // #218: the annotation becomes the release body, and v1.4.4-cli's told users to `npm update -g`.
  test("refuses notes that tell users to install through npm's global mode, before touching git", async () => {
    const { runner, calls } = fakeRunner();
    const npmNotes = "## Upgrade\n\nnpm update -g @drakulavich/kesha-voice-kit\n";

    await expect(createStableTag({ tag, notesPath: "notes.md", mode: "push" }, npmNotes, runner)).rejects.toThrow("bun add -g");
    expect(calls).toEqual([]);
  });

  // #1408: the release notes carry the docs/dogfood.md checklist, every item ticked.
  test("refuses notes without a fully ticked dogfood checklist, before touching git", async () => {
    const { runner, calls } = fakeRunner();
    const missing = "## Release\n\n- safer tagging\n";
    const unticked = `## Dogfood\n\n${ticked}\n- [ ] English reply\n`;
    const partial = `## Dogfood\n\n${ticked.split("\n")[0]}\n`;

    await expect(createStableTag({ tag, notesPath: "notes.md", mode: "push" }, missing, runner)).rejects.toThrow("docs/dogfood.md");
    await expect(createStableTag({ tag, notesPath: "notes.md", mode: "push" }, unticked, runner)).rejects.toThrow("- [ ] English reply");
    await expect(createStableTag({ tag, notesPath: "notes.md", mode: "push" }, partial, runner)).rejects.toThrow(`tick 1 of the ${dogfoodItems.length} items`);
    expect(calls).toEqual([]);
  });

  test.each(["push", "api"] as const)("leaves the dogfood checklist out of the %s tag annotation, which becomes the release body", async (mode) => {
    const { runner, annotations } = fakeRunner();

    await createStableTag({ tag, notesPath: "notes.md", mode }, notes, runner);

    expect(annotations).toEqual(["## Release\n\n- safer tagging\n\n## Follow-ups\n\n- [ ] not part of the dogfood run\n"]);
  });
});
