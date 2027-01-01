import {
  Clipboard,
  closeMainWindow,
  environment,
  getPreferenceValues,
  launchCommand,
  LaunchType,
  LocalStorage,
  showHUD,
} from "@raycast/api";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
// Without this import `ray build` compiles no Swift and still succeeds.
import "swift:../swift";
import {
  createDefaultDictationDeps,
  runDictation,
} from "./lib/dictation-controller";
import {
  helperExecutable,
  startHelper,
  stopRunningHelper,
} from "./lib/dictation-helper";
import type { DictationError } from "./lib/dictation-types";
import { saveTranscript } from "./lib/history";

export default async function Command() {
  const pidFile = join(environment.supportPath, "dictation.pid");
  await closeMainWindow();
  if (stopRunningHelper(pidFile)) return;

  mkdirSync(environment.supportPath, { recursive: true });
  await runDictation(
    getPreferenceValues<Preferences.DictateToClipboard>(),
    createDefaultDictationDeps({
      startHelper: (audioPath, handlers) =>
        startHelper(
          helperExecutable(environment.assetsPath),
          audioPath,
          pidFile,
          handlers,
        ),
      saveTranscript: (text) => saveTranscript(LocalStorage, text),
      copyToClipboard: (text) => Clipboard.copy(text),
      paste: (text) => Clipboard.paste(text),
      notify: (message) => showHUD(message),
      showError,
    }),
  );
}

async function showError(error: DictationError) {
  try {
    await launchCommand({
      name: "dictation-history",
      type: LaunchType.UserInitiated,
      context: { error },
    });
  } catch {
    // Raycast refuses to launch a command that the user has disabled.
    await showHUD(error.message);
  }
}
