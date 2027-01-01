import AVFoundation

/// Writes one device to a 16-bit WAV. The device stays the same when the macOS default changes.
final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
  let microphone: String
  var onLevel: (([Float]) -> Void)?
  var onEnd: (() -> Void)?

  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "kesha.recorder")
  private let file: FileHandle
  private var observers: [NSObjectProtocol] = []

  // Touched on `queue` only.
  private var format: AudioStreamBasicDescription?
  private var failure: Error?
  private var dataBytes = 0
  private var peak: Float = 0
  private var squares: [Float] = []
  private var frames = 0

  init(device: AVCaptureDevice, path: String) throws {
    microphone = device.localizedName
    guard FileManager.default.createFile(atPath: path, contents: Data(count: 44), attributes: [.posixPermissions: 0o600]) else {
      throw CocoaError(.fileWriteUnknown)
    }
    file = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
    try file.seekToEnd()
    super.init()

    let input = try AVCaptureDeviceInput(device: device)
    let output = AVCaptureAudioDataOutput()
    output.audioSettings = [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ]
    output.setSampleBufferDelegate(self, queue: queue)
    guard session.canAddInput(input), session.canAddOutput(output) else { throw AVError(.deviceNotConnected) }
    session.addInput(input)
    session.addOutput(output)

    let center = NotificationCenter.default
    observers.append(
      center.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: device, queue: .main) { [weak self] _ in
        self?.onEnd?()
      })
    observers.append(
      center.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] note in
        let error = note.userInfo?[AVCaptureSessionErrorKey] as? Error
        self?.queue.async { self?.failure = error }
        self?.onEnd?()
      })
  }

  func start() {
    DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
  }

  /// Calls back on the main queue with the loudest sample, once the file is complete.
  func finish(_ done: @escaping (Result<Float, Error>) -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
      self.session.stopRunning()
      let result: Result<Float, Error> = self.queue.sync {
        do {
          // A recording cut short by a lost device is still worth its text.
          if self.dataBytes == 0, let failure = self.failure { throw failure }
          try self.writeHeader()
          return .success(self.peak)
        } catch { return .failure(error) }
      }
      DispatchQueue.main.async { done(result) }
    }
  }

  func abandon() {
    onLevel = nil
    onEnd = nil
    DispatchQueue.global(qos: .userInitiated).async { self.session.stopRunning() }
  }

  func captureOutput(_: AVCaptureOutput, didOutput buffer: CMSampleBuffer, from _: AVCaptureConnection) {
    guard let description = CMSampleBufferGetFormatDescription(buffer),
      let stream = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
      let block = CMSampleBufferGetDataBuffer(buffer)
    else { return }
    let channels = Int(stream.mChannelsPerFrame)
    var samples = [Int16](repeating: 0, count: CMBlockBufferGetDataLength(block) / 2)
    guard channels > 0, !samples.isEmpty else { return }
    let bytes = samples.count * 2
    guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: bytes, destination: &samples) == noErr else { return }
    if format == nil {
      format = stream
      squares = [Float](repeating: 0, count: channels)
    }
    do {
      try file.write(contentsOf: samples.withUnsafeBytes { Data($0) })
      dataBytes += bytes
    } catch {
      failure = error
      DispatchQueue.main.async { self.onEnd?() }
      return
    }
    measure(samples, channels: squares.count, rate: stream.mSampleRate)
  }

  private func measure(_ samples: [Int16], channels: Int, rate: Double) {
    for (index, raw) in samples.enumerated() {
      let sample = Float(raw) / 32768
      peak = max(peak, abs(sample))
      squares[index % channels] += sample * sample
    }
    frames += samples.count / channels
    guard Double(frames) >= rate / 10 else { return }
    let channelRms = squares.map { ($0 / Float(frames)).squareRoot() }
    squares = [Float](repeating: 0, count: channels)
    frames = 0
    DispatchQueue.main.async { self.onLevel?(channelRms) }
  }

  private func writeHeader() throws {
    let channels = UInt32(format?.mChannelsPerFrame ?? 1)
    let rate = UInt32(format?.mSampleRate ?? 48000)
    var header = Data()
    func put<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { header.append(contentsOf: $0) } }
    header.append(contentsOf: "RIFF".utf8)
    put(UInt32(clamping: 36 + dataBytes))
    header.append(contentsOf: "WAVEfmt ".utf8)
    put(UInt32(16))
    put(UInt16(1))
    put(UInt16(channels))
    put(rate)
    put(rate * channels * 2)
    put(UInt16(channels * 2))
    put(UInt16(16))
    header.append(contentsOf: "data".utf8)
    put(UInt32(clamping: dataBytes))
    try file.seek(toOffset: 0)
    try file.write(contentsOf: header)
    try file.close()
  }
}
