import ExpoModulesCore
import BugSplat
import UniformTypeIdentifiers

/// Remembers which files to attach to crash reports, per session.
///
/// bugsplat-apple asks for attachments while it processes a pending crash
/// report, which happens during `start()` on the launch after the crash. The
/// paths that were configured in the session that crashed are what belong in
/// that report, so they are saved in UserDefaults keyed by `BugSplat.sessionID`
/// and looked up again from `attachmentsForBugSplat:sessionID:`. File contents
/// are read only at that point; files that no longer exist are skipped.
final class AttachmentStore {
  private static let defaultsKey = "BugsplatExpo.sessionAttachments"
  // Pending reports are processed on the very next launch, so only the last
  // few sessions are ever looked up.
  private static let maxSessions = 5

  private let lock = NSLock()
  private var paths: [String] = []
  private var sessionID: String?

  func add(_ path: String) {
    lock.lock()
    defer { lock.unlock() }
    if !paths.contains(path) {
      paths.append(path)
      persistLocked()
    }
  }

  func remove(_ path: String) {
    lock.lock()
    defer { lock.unlock() }
    if let index = paths.firstIndex(of: path) {
      paths.remove(at: index)
      persistLocked()
    }
  }

  /// Called after `start()`, once `BugSplat.sessionID` belongs to this session.
  func beginSession(_ id: UUID) {
    lock.lock()
    defer { lock.unlock() }
    sessionID = id.uuidString
    persistLocked()
  }

  func attachments(forSession id: UUID?) -> [BugSplatAttachment] {
    lock.lock()
    var selected = paths
    if let id = id?.uuidString,
       let entry = Self.loadEntries().first(where: { $0["session"] as? String == id }),
       let saved = entry["paths"] as? [String] {
      selected = saved.map(Self.expandHome)
    }
    lock.unlock()

    return selected.compactMap { path in
      guard let data = FileManager.default.contents(atPath: path) else {
        NSLog("[BugsplatExpo] Skipping missing attachment: %@", path)
        return nil
      }
      let url = URL(fileURLWithPath: path)
      let contentType = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
        ?? "application/octet-stream"
      return BugSplatAttachment(filename: url.lastPathComponent, attachmentData: data, contentType: contentType)
    }
  }

  private func persistLocked() {
    guard let sessionID = sessionID else { return }
    var entries = Self.loadEntries().filter { $0["session"] as? String != sessionID }
    entries.append(["session": sessionID, "paths": paths.map(Self.abbreviateHome)])
    if entries.count > Self.maxSessions {
      entries.removeFirst(entries.count - Self.maxSessions)
    }
    UserDefaults.standard.set(entries, forKey: Self.defaultsKey)
  }

  // The app's data container path can change between launches (for example
  // after an app update), so paths inside it are saved relative to it.
  private static let homePrefix = "~/"

  private static func abbreviateHome(_ path: String) -> String {
    let home = NSHomeDirectory() + "/"
    return path.hasPrefix(home) ? homePrefix + path.dropFirst(home.count) : path
  }

  private static func expandHome(_ path: String) -> String {
    return path.hasPrefix(homePrefix)
      ? NSHomeDirectory() + "/" + path.dropFirst(homePrefix.count)
      : path
  }

  private static func loadEntries() -> [[String: Any]] {
    return UserDefaults.standard.array(forKey: defaultsKey) as? [[String: Any]] ?? []
  }
}

class BugsplatDelegate: NSObject, BugSplatDelegate {
  weak var module: BugsplatExpoModule?
  let attachmentStore: AttachmentStore

  init(attachmentStore: AttachmentStore) {
    self.attachmentStore = attachmentStore
  }

  // Explicit selectors so these match the Objective-C protocol requirements
  // exactly; an optional requirement with a mismatched Swift name is silently
  // never called.

  @objc(bugSplatWillSendCrashReport:sessionID:)
  func bugSplatWillSendCrashReport(_ bugSplat: BugSplat, sessionID: UUID?) {
    NSLog("[BugsplatExpo] Will send crash report")
    module?.emitCrashReportEvent(type: "willSend", sessionID: sessionID)
  }

  @objc(bugSplatDidFinishSendingCrashReport:sessionID:)
  func bugSplatDidFinishSendingCrashReport(_ bugSplat: BugSplat, sessionID: UUID?) {
    NSLog("[BugsplatExpo] Finished sending crash report")
    module?.emitCrashReportEvent(type: "sent", sessionID: sessionID)
  }

  @objc(bugSplat:didFailWithError:sessionID:)
  func bugSplat(_ bugSplat: BugSplat, didFailWithError error: Error, sessionID: UUID?) {
    NSLog("[BugsplatExpo] Failed to send crash report: %@", error.localizedDescription)
    module?.emitCrashReportEvent(type: "failed", sessionID: sessionID, error: error.localizedDescription)
  }

  @objc(bugSplatWillCancelSendingCrashReport:)
  func bugSplatWillCancelSendingCrashReport(_ bugSplat: BugSplat) {
    NSLog("[BugsplatExpo] User cancelled sending crash report")
  }

  // Called from start() on the launch after a crash or fatal hang, with the ID
  // of the session the report was recorded in.
  @objc(attachmentsForBugSplat:sessionID:)
  func attachments(for bugSplat: BugSplat, sessionID: UUID?) -> [BugSplatAttachment] {
    var attachments = attachmentStore.attachments(forSession: sessionID)
    for files in [SessionFiles.replay, SessionFiles.breadcrumbs] {
      if let attachment = files.attachment(forSession: sessionID) {
        attachments.append(attachment)
      }
    }
    return attachments
  }
}

public class BugsplatExpoModule: Module {
  private var database: String = ""
  private var applicationName: String = ""
  private var applicationVersion: String = ""
  private var appKey: String = ""
  private var userName: String = ""
  private var userEmail: String = ""
  private var attributes: [String: String] = [:]
  private let attachmentStore = AttachmentStore()
  private lazy var bugsplatDelegate: BugsplatDelegate = {
    let delegate = BugsplatDelegate(attachmentStore: attachmentStore)
    delegate.module = self
    return delegate
  }()

  func emitCrashReportEvent(type: String, sessionID: UUID?, error: String? = nil) {
    var body: [String: Any] = ["type": type]
    if let sessionID = sessionID {
      body["sessionId"] = sessionID.uuidString
    }
    if let error = error {
      body["error"] = error
    }
    sendEvent("onCrashReport", body)
  }

  public func definition() -> ModuleDefinition {
    Name("BugsplatExpo")

    Events("onCrashReport")

    OnCreate {
      ReplayRecorder.shared.reset()
    }

    AsyncFunction("init") { (database: String, application: String, version: String, options: [String: Any]?) in
      self.database = database
      self.applicationName = application
      self.applicationVersion = version

      let bs = BugSplat.shared()
      bs.delegate = self.bugsplatDelegate
      bs.bugSplatDatabase = database
      bs.applicationName = application
      bs.applicationVersion = version
      bs.autoSubmitCrashReport = true
      // Default-on for the Expo wrapper. BugSplat-Apple ships hangDetection
      // off by default (BOOL property, default NO) so opt-in is required. We
      // flip it on so hang() and real production hangs produce reports
      // without consumers having to remember an extra setup call.
      bs.enableHangDetection = true

      if let opts = options {
        if let autoSubmit = opts["autoSubmitCrashReport"] as? Bool {
          bs.autoSubmitCrashReport = autoSubmit
        }
        if let enableHang = opts["enableHangDetection"] as? Bool {
          bs.enableHangDetection = enableHang
        }
        if let threshold = opts["hangDetectionThreshold"] as? Double {
          bs.hangDetectionThreshold = threshold
        }
        if let name = opts["userName"] as? String {
          bs.userName = name
          self.userName = name
        }
        if let email = opts["userEmail"] as? String {
          bs.userEmail = email
          self.userEmail = email
        }
        if let key = opts["appKey"] as? String {
          bs.appKey = key
          self.appKey = key
        }
        if let desc = opts["description"] as? String {
          bs.notes = desc
        }
        if let attrs = opts["attributes"] as? [String: String] {
          for (key, value) in attrs {
            _ = bs.set(value, for: key)
            self.attributes[key] = value
          }
        }
        if let paths = opts["attachments"] as? [String] {
          for path in paths {
            self.attachmentStore.add(path)
          }
        }
      }

      bs.start()
      self.attachmentStore.beginSession(bs.sessionID)

      if let replay = ReplayRing.Config(options?["replay"] as? [String: Any]) {
        SessionFiles.replay.removeAll(except: bs.sessionID)
        ReplayRecorder.shared.start(replay, sessionID: bs.sessionID)
      } else {
        ReplayRecorder.shared.disable()
        SessionFiles.replay.removeAll(except: nil)
      }

      if options?["breadcrumbs"] as? Bool == true {
        SessionFiles.breadcrumbs.removeAll(except: bs.sessionID)
        SessionFiles.breadcrumbs.prepareRoot()
        BreadcrumbFile.shared.open(SessionFiles.breadcrumbs.file(forSession: bs.sessionID))
      } else {
        BreadcrumbFile.shared.close()
        SessionFiles.breadcrumbs.removeAll(except: nil)
      }
    }
    // BugSplat-Apple's start() records the calling thread as the main thread for hang
    // reports, so it must run on main rather than Expo's background function queue.
    .runOnQueue(.main)

    Function("setUser") { (name: String, email: String) in
      self.userName = name
      self.userEmail = email
      BugSplat.shared().userName = name
      BugSplat.shared().userEmail = email
    }

    Function("setAttribute") { (key: String, value: String) in
      self.attributes[key] = value
      _ = BugSplat.shared().set(value, for: key)
    }

    Function("removeAttribute") { (key: String) in
      self.attributes.removeValue(forKey: key)
      _ = BugSplat.shared().set(nil, for: key)
    }

    Function("addAttachment") { (path: String) in
      self.attachmentStore.add(path)
    }

    Function("removeAttachment") { (path: String) in
      self.attachmentStore.remove(path)
    }

    Function("pauseReplay") {
      _ = ReplayRecorder.shared.pause()
    }

    Function("resumeReplay") {
      ReplayRecorder.shared.resume()
    }

    AsyncFunction("readReplay") { () -> Data? in
      return ReplayRecorder.shared.read()
    }

    Function("readBreadcrumbs") { () -> Data? in
      return BreadcrumbFile.shared.read()
    }

    Function("writeBreadcrumbs") { (offset: Int, bytes: Data) in
      BreadcrumbFile.shared.write(bytes, at: offset)
    }

    Function("crash") {
      // Force-unwrap of nil — the pattern bugsplat-apple's own samples use.
      // Produces a Swift runtime trap that PLCrashReporter catches and
      // symbolicates cleanly. Preserved by the Release optimizer (force-unwrap
      // is treated as observable). The earlier NSArray.object(at: 99) trick
      // was being optimized out (discarded result + ObjC-bridged side effect
      // the Swift optimizer doesn't model).
      let prop: Int? = nil
      _ = prop!
    }

    Function("hang") {
      // Dispatch to the main thread so the function returns immediately and the
      // JS thread stays responsive while the UI freezes. Thread.sleep(until:
      // .distantFuture) blocks main indefinitely — matches the macOS sample's
      // simulateHang. When the Apple SDK's hang tracker is enabled, a fatal-hang
      // report is persisted; otherwise the user can force-quit to test crash
      // reporting on the next launch.
      DispatchQueue.main.async {
        Thread.sleep(until: .distantFuture)
      }
    }
  }
}

private extension ReplayRing.Config {
  /// The resolved options from `resolveReplay()` in src/replay.ts, or nil when replay is off.
  init?(_ options: [String: Any]?) {
    guard let options = options,
          let slotCount = options["frameCount"] as? NSNumber,
          let slotCapacity = options["slotCapacity"] as? NSNumber,
          let intervalMs = options["intervalMs"] as? NSNumber,
          let maxSize = options["maxSize"] as? NSNumber else { return nil }
    self.init(slotCount: slotCount.intValue, slotCapacity: slotCapacity.intValue,
              intervalMs: intervalMs.intValue, maxSize: maxSize.intValue,
              sdkVersion: options["sdkVersion"] as? String ?? "")
  }
}
