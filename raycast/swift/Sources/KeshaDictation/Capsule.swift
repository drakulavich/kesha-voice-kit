import AppKit

/// A floating panel over every app, full-screen ones included, that takes neither focus nor clicks.
final class Capsule {
  var warning = false
  var transcribing = false

  private let view = CapsuleView(frame: NSRect(x: 0, y: 0, width: 240, height: 62))
  private let panel: NSPanel
  private var timer: Timer?
  private var startedAt: Double?

  init() {
    panel = NSPanel(contentRect: view.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.contentView = view
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.level = .screenSaver
    panel.ignoresMouseEvents = true
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
  }

  func show(microphone: String) {
    view.microphone = microphone
    let mouse = NSEvent.mouseLocation
    if let screen = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main {
      panel.setFrameOrigin(NSPoint(x: screen.frame.midX - view.frame.width / 2, y: screen.visibleFrame.minY + 48))
    }
    panel.orderFrontRegardless()
    timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in self?.refresh() }
  }

  func add(level rms: Float) {
    let now = ProcessInfo.processInfo.systemUptime
    if startedAt == nil { startedAt = now }
    // -50 dBFS is an empty bar: a quiet room stays flat, as in the old meter.
    let loudness = rms > 0 ? (20 * log10(Double(rms)) + 50) / 40 : 0
    view.levels.removeFirst()
    view.levels.append(min(1, max(0, loudness)))
    view.lastLevelAt = now
  }

  func hide() {
    timer?.invalidate()
    panel.orderOut(nil)
  }

  private func refresh() {
    let now = ProcessInfo.processInfo.systemUptime
    let seconds = Int(now - (startedAt ?? now))
    view.time = String(format: "%d:%02d", seconds / 60, seconds % 60)
    view.transcribing = transcribing
    view.warning = warning && !transcribing
    view.now = now
    view.needsDisplay = true
  }
}

final class CapsuleView: NSView {
  static let bars = 29
  static let icon = NSImage(systemSymbolName: "mic.fill", accessibilityDescription: "Microphone")?
    .withSymbolConfiguration(.init(pointSize: 11, weight: .regular).applying(.init(paletteColors: [.white])))
  var levels = [Double](repeating: 0, count: CapsuleView.bars)
  var lastLevelAt = 0.0
  var now = 0.0
  var time = "0:00"
  var microphone = ""
  var transcribing = false
  var warning = false

  override func draw(_: NSRect) {
    NSColor(white: 0.08, alpha: 0.94).setFill()
    NSBezierPath(roundedRect: bounds, xRadius: 20, yRadius: 20).fill()
    let middle = bounds.maxY - 21
    let left = 20.0
    let label = transcribing ? "Transcribing" : time
    let attributes: [NSAttributedString.Key: Any] = [
      .font: NSFont.monospacedDigitSystemFont(ofSize: transcribing ? 11 : 13, weight: .medium),
      .foregroundColor: NSColor.white,
    ]
    let size = label.size(withAttributes: attributes)
    label.draw(at: NSPoint(x: bounds.maxX - 18 - size.width, y: middle - size.height / 2), withAttributes: attributes)
    drawWave(left: left, right: bounds.maxX - 30 - size.width, middle: middle)

    let clipped = NSMutableParagraphStyle()
    clipped.lineBreakMode = .byTruncatingTail
    let icon = warning ? nil : Self.icon
    icon?.draw(at: NSPoint(x: left, y: 14 - (icon?.size.height ?? 0) / 2), from: .zero, operation: .sourceOver, fraction: 0.65)
    let textLeft = left + (icon.map { $0.size.width + 4 } ?? 0)
    (warning ? "No speech, stopping soon" : microphone).draw(
      in: NSRect(x: textLeft, y: 7, width: bounds.width - textLeft - 18, height: 14),
      withAttributes: [
        .font: NSFont.systemFont(ofSize: 11),
        .foregroundColor: warning ? NSColor.systemOrange : NSColor(white: 1, alpha: 0.65),
        .paragraphStyle: clipped,
      ])
  }

  private func drawWave(left: Double, right: Double, middle: Double) {
    let step = 4.5
    NSGraphicsContext.saveGraphicsState()
    NSRect(x: left, y: 0, width: right - left, height: bounds.height).clip()
    NSColor(white: 1, alpha: transcribing ? 0.5 : 0.95).setFill()
    // New levels come ten times a second; the wave slides by one bar between them.
    let slide = transcribing ? 0 : min(1, (now - lastLevelAt) * 10)
    for index in 0..<Self.bars {
      let fromRight = Double(Self.bars - 1 - index)
      let level = transcribing ? 0.25 + 0.2 * sin(now * 8 - Double(index) * 0.5) : levels[index]
      let height = max(3, level * 26)
      let x = right - 2.5 - (fromRight + slide - 1) * step
      NSBezierPath(roundedRect: NSRect(x: x, y: middle - height / 2, width: 2.5, height: height), xRadius: 1.25, yRadius: 1.25).fill()
    }
    NSGraphicsContext.restoreGraphicsState()
  }
}
