import AVFoundation
import AppKit
import Carbon.HIToolbox

enum Event: Encodable {
  case level([Float])
  case recorded(peak: Float, microphone: String, canPaste: Bool)
  case cancelled

  private enum Key: String, CodingKey { case event, channelRms, peak, microphone, canPaste }

  func encode(to encoder: Encoder) throws {
    var line = encoder.container(keyedBy: Key.self)
    switch self {
    case .level(let channelRms):
      try line.encode("level", forKey: .event)
      try line.encode(channelRms, forKey: .channelRms)
    case .recorded(let peak, let microphone, let canPaste):
      try line.encode("recorded", forKey: .event)
      try line.encode(peak, forKey: .peak)
      try line.encode(microphone, forKey: .microphone)
      try line.encode(canPaste, forKey: .canPaste)
    case .cancelled:
      try line.encode("cancelled", forKey: .event)
    }
  }
}

func emit(_ event: Event) {
  guard var line = try? JSONEncoder().encode(event) else { return }
  line.append(0x0A)
  line.withUnsafeBytes { _ = write(STDOUT_FILENO, $0.baseAddress, $0.count) }
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data(message.utf8))
  exit(EXIT_FAILURE)
}

/// The command treats this code as "another session is running", not as an error.
let busyExitCode: Int32 = 3

final class Session {
  private enum Phase { case starting, recording, transcribing, closing }

  private let audioPath: String
  private let pidFile: String
  private let capsule = Capsule()
  private var phase = Phase.starting
  private var recorder: Recorder?
  private var hotKeys: [EventHotKeyRef] = []
  private var heldKeys = Set<UInt32>()
  private var input = Data()
  private var sources: [DispatchSourceProtocol] = []

  init(audioPath: String, pidFile: String) {
    self.audioPath = audioPath
    self.pidFile = pidFile
  }

  func start() {
    takeLock()
    watchCommand()
    requestMicrophone { self.record() }
  }

  /// The lock lives as long as the process, so a pid in an unlocked file is stale.
  private func takeLock() {
    let lock = open(pidFile, O_RDWR | O_CREAT, 0o600)
    guard lock >= 0 else { fail("Cannot open \(pidFile): \(String(cString: strerror(errno)))") }
    guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { exit(busyExitCode) }
    signal(SIGUSR1, SIG_IGN)
    let stop = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    stop.setEventHandler { self.stop() }
    stop.resume()
    sources.append(stop)
    // Written after the handler: an unhandled SIGUSR1 would kill the helper.
    ftruncate(lock, 0)
    let pid = "\(getpid())"
    _ = pid.withCString { write(lock, $0, strlen($0)) }
  }

  private func watchCommand() {
    let source = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
    source.setEventHandler {
      var buffer = [UInt8](repeating: 0, count: 256)
      let count = read(STDIN_FILENO, &buffer, buffer.count)
      guard count > 0 else {
        source.cancel()
        self.close()
        return
      }
      self.input.append(contentsOf: buffer[..<count])
      while let end = self.input.firstIndex(of: 0x0A) {
        self.obey(String(decoding: self.input[..<end], as: UTF8.self))
        self.input.removeSubrange(...end)
      }
    }
    source.resume()
    sources.append(source)
  }

  private func obey(_ command: String) {
    switch command {
    case "warn on": capsule.warning = true
    case "warn off": capsule.warning = false
    default: break
    }
  }

  private func requestMicrophone(then start: @escaping () -> Void) {
    let denied = "Raycast has no access to the microphone. Allow it in System Settings, Privacy & Security, Microphone, then dictate again."
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: start()
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .audio) { granted in
        DispatchQueue.main.async {
          guard granted else { fail(denied) }
          start()
        }
      }
    default: fail(denied)
    }
  }

  private func record() {
    guard phase == .starting else { return }
    guard let device = AVCaptureDevice.default(for: .audio) else { fail("No microphone is connected.") }
    do {
      let recorder = try Recorder(device: device, path: audioPath)
      recorder.onLevel = { [weak self] channelRms in
        guard let self, self.phase == .recording else { return }
        self.capsule.add(level: channelRms.max() ?? 0)
        emit(.level(channelRms))
      }
      recorder.onEnd = { [weak self] in self?.stop() }
      self.recorder = recorder
      phase = .recording
      capsule.show(microphone: device.localizedName)
      registerHotKeys()
      recorder.start()
    } catch {
      fail("Cannot record from \(device.localizedName): \(error.localizedDescription)")
    }
  }

  private func stop() {
    // Nothing is recorded yet: macOS is still asking for the microphone.
    if phase == .starting { return cancel() }
    guard phase == .recording, let recorder else { return }
    phase = .transcribing
    capsule.transcribing = true
    recorder.finish { result in
      switch result {
      case .success(let peak):
        emit(.recorded(peak: peak, microphone: recorder.microphone, canPaste: AXIsProcessTrusted()))
      case .failure(let error):
        fail("Cannot record from \(recorder.microphone): \(error.localizedDescription)")
      }
    }
  }

  private func cancel() {
    guard phase != .closing else { return }
    emit(.cancelled)
    close()
  }

  private func close() {
    guard phase != .closing else { return }
    phase = .closing
    capsule.hide()
    recorder?.abandon()
    exitWhenKeysAreUp()
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { exit(EXIT_SUCCESS) }
  }

  /// Exiting frees the keys, and one still held would repeat into the app.
  private func exitWhenKeysAreUp() {
    if phase == .closing, heldKeys.isEmpty { exit(EXIT_SUCCESS) }
  }

  private func registerHotKeys() {
    var events = [kEventHotKeyPressed, kEventHotKeyReleased].map {
      EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32($0))
    }
    InstallEventHandler(
      GetApplicationEventTarget(),
      { _, event, context in
        var id = EventHotKeyID()
        GetEventParameter(
          event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
          nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
        Unmanaged<Session>.fromOpaque(context!).takeUnretainedValue()
          .key(id.id, pressed: GetEventKind(event) == UInt32(kEventHotKeyPressed))
        return noErr
      }, events.count, &events, Unmanaged.passUnretained(self).toOpaque(), nil)
    for code in [kVK_Return, kVK_ANSI_KeypadEnter, kVK_Escape] {
      var hotKey: EventHotKeyRef?
      RegisterEventHotKey(
        UInt32(code), 0, EventHotKeyID(signature: 0x4B45_5348, id: UInt32(code)),
        GetApplicationEventTarget(), 0, &hotKey)
      if let hotKey { hotKeys.append(hotKey) }
    }
  }

  private func key(_ code: UInt32, pressed: Bool) {
    guard pressed else {
      heldKeys.remove(code)
      exitWhenKeysAreUp()
      return
    }
    heldKeys.insert(code)
    if Int(code) == kVK_Escape { cancel() } else { stop() }
  }
}
