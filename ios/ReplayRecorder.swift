import UIKit

/// Takes a screenshot of the app every interval and keeps the latest in a `ReplayRing`.
///
/// One per process: a JavaScript reload creates a new module, and the recording continues in the
/// same file. Views can only be drawn on the main thread; encoding and writing happen on `queue`.
final class ReplayRecorder {
  static let shared = ReplayRecorder()

  private let queue = DispatchQueue(label: "com.bugsplat.expo.replay", qos: .utility)

  // Main thread only.
  private var config: ReplayRing.Config?
  private var timer: Timer?
  private var busy = false

  // `queue` only.
  private var ring: ReplayRing?
  private var previous: Data?

  // Guarded by `lock`. `generation` changes on every pause, so a screenshot taken before a pause
  // and still being encoded is dropped, and a resume that a later pause overtook does nothing.
  private let lock = NSLock()
  private var paused = false
  private var generation = 0

  /// Call on the main thread.
  func start(_ config: ReplayRing.Config, sessionID: UUID) {
    if self.config != config {
      guard let url = SessionFiles.replay.file(forSession: sessionID) else { return }
      SessionFiles.replay.prepareRoot()
      self.config = config
      let startMicros = Self.nowMicros()
      queue.async {
        self.ring?.close()
        try? FileManager.default.removeItem(at: url)
        self.ring = ReplayRing(url: url, config: config, sessionID: sessionID, startMicros: startMicros)
        self.previous = nil
      }
    }
    restartTimer()
  }

  /// Replay is off. Call on the main thread. Returns once a frame being written is done, so the
  /// recording can be deleted.
  func disable() {
    timer?.invalidate()
    timer = nil
    config = nil
    queue.sync {
      self.ring?.close()
      self.ring = nil
    }
  }

  /// Stops recording and forgets a pause. For a new JavaScript runtime, which hasn't called
  /// `init()` or `pauseReplay()` yet.
  func reset() {
    let generation = pause()
    DispatchQueue.main.async {
      self.timer?.invalidate()
      self.timer = nil
      _ = self.endPause(generation)
    }
  }

  /// Returns the pause's generation, to pass to `endPause`.
  func pause() -> Int {
    lock.lock()
    defer { lock.unlock() }
    paused = true
    generation += 1
    return generation
  }

  func resume() {
    lock.lock()
    let generation = self.generation
    lock.unlock()
    // On the main thread, where the timer fires, so a full interval passes before the next
    // screenshot.
    DispatchQueue.main.async {
      if self.endPause(generation), self.timer != nil {
        self.restartTimer()
      }
    }
  }

  /// This run's recording, or nil before its first frame.
  func read() -> Data? {
    queue.sync {
      guard let ring = ring else { return nil }
      return try? Data(contentsOf: ring.url)
    }
  }

  private func restartTimer() {
    timer?.invalidate()
    guard let config = config else { return }
    let timer = Timer(timeInterval: Double(config.intervalMs) / 1000, repeats: true) { [weak self] _ in
      self?.capture()
    }
    // Default mode, so no screenshot is taken while the user scrolls: each one blocks the main
    // thread for about 45 ms on a device, which shows as a stutter. A timer that came due during
    // the scroll fires when it ends.
    RunLoop.main.add(timer, forMode: .default)
    self.timer = timer
  }

  private func capture() {
    guard let config = config, !busy, let generation = activeGeneration,
          let image = Self.screenshot(maxSize: CGFloat(config.maxSize)) else { return }
    let time = Self.nowMicros()
    busy = true
    queue.async {
      self.store(image, time: time, config: config, generation: generation)
      DispatchQueue.main.async { self.busy = false }
    }
  }

  private func store(_ image: UIImage, time: Int64, config: ReplayRing.Config, generation: Int) {
    guard var jpeg = image.jpegData(compressionQuality: 0.6) else { return }
    if jpeg.count > config.slotCapacity {
      guard let smaller = image.jpegData(compressionQuality: 0.3) else { return }
      jpeg = smaller
    }
    guard jpeg != previous, activeGeneration == generation else { return }
    do {
      if try ring?.add(jpeg: jpeg, width: Int(image.size.width), height: Int(image.size.height), timeMicros: time) == true {
        previous = jpeg
      }
    } catch {
      NSLog("[BugsplatExpo] Replay stopped: %@", error.localizedDescription)
      ring?.close()
      ring = nil
      DispatchQueue.main.async {
        // Unless replay was started again with other options in the meantime.
        guard self.config == config else { return }
        self.timer?.invalidate()
        self.timer = nil
        self.config = nil
      }
    }
  }

  /// The windows of the active scene, scaled so the longer side is at most `maxSize` pixels. Nil
  /// while the app isn't in the foreground.
  private static func screenshot(maxSize: CGFloat) -> UIImage? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) else { return nil }
    // UIKit adds a window for the keyboard and text selection, which has nothing of the app's and
    // takes as long to draw as any other.
    let windows = scene.windows
      .filter { !$0.isHidden && $0.alpha > 0 && NSStringFromClass(type(of: $0)) != "UITextEffectsWindow" }
      .sorted { $0.windowLevel < $1.windowLevel }
    let bounds = scene.coordinateSpace.bounds
    guard !windows.isEmpty, bounds.width > 0, bounds.height > 0 else { return nil }

    let scale = min(1, maxSize / max(bounds.width, bounds.height))
    let size = CGSize(width: max(1, (bounds.width * scale).rounded()),
                      height: max(1, (bounds.height * scale).rounded()))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    // Not opaque, or drawing a window would erase the windows under it.
    format.opaque = false
    format.preferredRange = .standard
    return UIGraphicsImageRenderer(size: size, format: format).image { _ in
      for window in windows {
        let frame = window.frame.applying(CGAffineTransform(scaleX: scale, y: scale))
        window.drawHierarchy(in: frame, afterScreenUpdates: false)
      }
    }
  }

  /// Nil while paused.
  private var activeGeneration: Int? {
    lock.lock()
    defer { lock.unlock() }
    return paused ? nil : generation
  }

  /// Returns false when nothing was paused, or when there was another pause after `generation`.
  private func endPause(_ generation: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard paused, self.generation == generation else { return false }
    paused = false
    return true
  }

  private static func nowMicros() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1_000_000)
  }
}
