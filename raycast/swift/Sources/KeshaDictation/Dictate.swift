import AppKit
import RaycastSwiftMacros

/// Started by its path from `src/lib/dictation-helper.ts`, which also reads what it prints.
@raycast func dictate(audioPath: String, pidFile: String) {
  signal(SIGPIPE, SIG_IGN)
  NSApplication.shared.setActivationPolicy(.accessory)
  let session = Session(audioPath: audioPath, pidFile: pidFile)
  session.start()
  withExtendedLifetime(session) { NSApplication.shared.run() }
}
