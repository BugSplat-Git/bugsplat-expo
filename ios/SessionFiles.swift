import BugSplat
import Foundation

/// A file that each run records into, such as its replay: one folder per run, named by its
/// BugSplat session ID. Crash and hang reports are built at the next launch, when a new run is
/// already recording, so a report is given the file of its own session or none.
struct SessionFiles {
  static let replay = SessionFiles(folder: "Replay", fileName: "replay.bsr")
  static let breadcrumbs = SessionFiles(folder: "Breadcrumbs", fileName: "breadcrumbs.bsb")

  let folder: String
  let fileName: String

  private var root: URL? {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent("BugsplatExpo", isDirectory: true)
      .appendingPathComponent(folder, isDirectory: true)
  }

  func file(forSession id: UUID) -> URL? {
    root?.appendingPathComponent(id.uuidString, isDirectory: true).appendingPathComponent(fileName)
  }

  func attachment(forSession id: UUID?) -> BugSplatAttachment? {
    guard let id = id, let url = file(forSession: id), let data = try? Data(contentsOf: url) else {
      return nil
    }
    return BugSplatAttachment(filename: fileName, attachmentData: data, contentType: "application/octet-stream")
  }

  /// Deletes the files of earlier runs. Call after `BugSplat.start()`, which copies the
  /// attachments of every pending report.
  func removeAll(except id: UUID?) {
    guard let root = root,
          let runs = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
    else { return }
    for run in runs where run.lastPathComponent != id?.uuidString {
      try? FileManager.default.removeItem(at: run)
    }
  }

  func prepareRoot() {
    guard var root = root else { return }
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? root.setResourceValues(values)
  }
}
