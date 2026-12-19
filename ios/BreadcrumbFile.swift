import Foundation

/// This run's `breadcrumbs.bsb`. src/breadcrumbRing.ts lays out its bytes; this only writes them
/// to disk, at once, so an entry added right before a crash is in the report.
///
/// One per process: after a JavaScript reload, the new runtime reads the file and continues it.
final class BreadcrumbFile {
  static let shared = BreadcrumbFile()

  // Written from the JavaScript thread, opened and closed from the main thread.
  private let lock = NSLock()
  private var url: URL?
  private var file: FileHandle?

  func open(_ url: URL?) {
    lock.lock()
    defer { lock.unlock() }
    guard self.url != url else { return }
    closeLocked()
    self.url = url
  }

  func close() {
    lock.lock()
    defer { lock.unlock() }
    closeLocked()
  }

  /// This run's entries, or nil before the first one.
  func read() -> Data? {
    lock.lock()
    defer { lock.unlock() }
    return url.flatMap { try? Data(contentsOf: $0) }
  }

  func write(_ data: Data, at offset: Int) {
    lock.lock()
    defer { lock.unlock() }
    guard let url = url else { return }
    do {
      let file = try self.file ?? create(url)
      try file.seek(toOffset: UInt64(offset))
      try file.write(contentsOf: data)
    } catch {
      NSLog("[BugsplatExpo] Breadcrumbs are no longer written to disk: %@", error.localizedDescription)
      closeLocked()
    }
  }

  private func create(_ url: URL) throws -> FileHandle {
    let manager = FileManager.default
    if !manager.fileExists(atPath: url.path) {
      try manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data().write(to: url)
    }
    let file = try FileHandle(forWritingTo: url)
    self.file = file
    return file
  }

  private func closeLocked() {
    try? file?.close()
    file = nil
    url = nil
  }
}
