package expo.modules.bugsplatexpo

import android.app.Activity
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.exception.Exceptions
import com.bugsplat.android.BugSplat
import com.bugsplat.android.BugSplatBridge

class BugsplatExpoModule : Module() {
  private var database: String = ""
  private var applicationName: String = ""
  private var applicationVersion: String = ""
  private var attributes: MutableMap<String, String> = mutableMapOf()
  // Every attachment path, passed to initBugSplat. After init, changes are also
  // forwarded to BugSplat.addAttachment / removeAttachment.
  private val attachments: MutableSet<String> = linkedSetOf()
  // The attachments this module adds itself: the replay and the breadcrumbs.
  private var recordings: List<String> = emptyList()
  @Volatile private var initialized = false

  private val currentActivity: Activity
    get() = appContext.currentActivity ?: throw Exceptions.MissingActivity()

  override fun definition() = ModuleDefinition {
    Name("BugsplatExpo")

    // Declared so JS can subscribe on every platform. bugsplat-android has no
    // public upload callback, so nothing is emitted on Android.
    Events("onCrashReport")

    OnCreate {
      ReplayRecorder.reset()
    }

    AsyncFunction("init") { database: String, application: String, version: String, options: Map<String, Any>? ->
      this@BugsplatExpoModule.database = database
      this@BugsplatExpoModule.applicationName = application
      this@BugsplatExpoModule.applicationVersion = version

      // User, email, key and notes go through bugsplat-android's typed setters,
      // which fill the report's own fields on crash, ANR and feedback reports.
      // They may be called before init: bugsplat-android replays them once
      // initBugSplat has run, and ANR reports from the previous session (which
      // initBugSplat uploads) read them at that point.
      options?.let { opts ->
        (opts["appKey"] as? String)?.let { BugSplat.setKey(it) }
        (opts["userName"] as? String)?.let { BugSplat.setUser(it) }
        (opts["userEmail"] as? String)?.let { BugSplat.setEmail(it) }
        (opts["description"] as? String)?.let { BugSplat.setNotes(it) }
        @Suppress("UNCHECKED_CAST")
        (opts["attributes"] as? Map<String, String>)?.let { attributes.putAll(it) }
        @Suppress("UNCHECKED_CAST")
        (opts["attachments"] as? List<String>)?.let { synchronized(attachments) { attachments.addAll(it) } }
      }

      // Run initBugSplat on the main thread — Crashpad handler setup requires it
      val activity = currentActivity
      val replay = replayConfig(options?.get("replay"))
      val breadcrumbs = options?.get("breadcrumbs") == true
      synchronized(attachments) {
        attachments.removeAll(recordings.toSet())
        recordings = listOfNotNull(
          if (replay != null) ReplayRecorder.prepare(activity) else null,
          if (breadcrumbs) BreadcrumbFile.prepare(activity) else null
        )
        attachments.addAll(recordings)
      }
      if (replay == null) {
        ReplayRecorder.disable(activity)
      }
      if (!breadcrumbs) {
        BreadcrumbFile.disable(activity)
      }
      val attrs = if (attributes.isNotEmpty()) HashMap(attributes) else null
      val attach = synchronized(attachments) { if (attachments.isNotEmpty()) attachments.toTypedArray() else null }
      val latch = java.util.concurrent.CountDownLatch(1)
      var initError: Exception? = null

      activity.runOnUiThread {
        try {
          if (attrs != null || attach != null) {
            BugSplatBridge.initBugSplat(activity, database, application, version, attrs ?: mutableMapOf(), attach)
          } else {
            BugSplatBridge.initBugSplat(activity, database, application, version)
          }
        } catch (e: Exception) {
          Log.e("BugsplatExpo", "initBugSplat failed", e)
          initError = e
        } finally {
          latch.countDown()
        }
      }

      latch.await()
      initError?.let { throw it }

      // addAttachment/removeAttachment calls made while initBugSplat ran only
      // changed the local set, so forward the difference from the snapshot.
      // Setting initialized under the same lock means later calls forward
      // their own change instead.
      synchronized(attachments) {
        val sent = attach?.toSet() ?: emptySet()
        sent.filterNot { it in attachments }.forEach { BugSplat.removeAttachment(it) }
        attachments.filterNot { it in sent }.forEach { BugSplat.addAttachment(it) }
        initialized = true
      }

      if (replay != null) {
        ReplayRecorder.start(replay) { appContext.currentActivity }
      }
    }

    Function("setUser") { name: String, email: String ->
      BugSplat.setUser(name)
      BugSplat.setEmail(email)
    }

    Function("setAttribute") { key: String, value: String ->
      attributes[key] = value

      if (initialized) {
        BugSplatBridge.setAttribute(key, value)
      }
    }

    Function("removeAttribute") { key: String ->
      attributes.remove(key)

      if (initialized) {
        BugSplatBridge.removeAttribute(key)
      }
    }

    Function("addAttachment") { path: String ->
      synchronized(attachments) {
        attachments.add(path)
        if (initialized) {
          BugSplat.addAttachment(path)
        }
      }
    }

    Function("removeAttachment") { path: String ->
      synchronized(attachments) {
        attachments.remove(path)
        if (initialized) {
          BugSplat.removeAttachment(path)
        }
      }
    }

    Function("pauseReplay") {
      ReplayRecorder.pause()
      Unit
    }

    Function("resumeReplay") {
      ReplayRecorder.resume()
    }

    AsyncFunction("readReplay") {
      ReplayRecorder.read()
    }

    Function("readBreadcrumbs") {
      BreadcrumbFile.read()
    }

    Function("writeBreadcrumbs") { offset: Int, bytes: ByteArray ->
      BreadcrumbFile.write(offset, bytes)
    }

    Function("crash") {
      BugSplatBridge.crash()
    }

    Function("hang") {
      // Dispatch to the UI thread so the function returns immediately and the
      // JS thread stays responsive while the main thread spins in a native loop.
      // BugSplatBridge.hang() never returns — Android's ANR detector fires after
      // ~5s of unresponsive input, producing a dump with symbolicated native frames.
      currentActivity.runOnUiThread {
        BugSplatBridge.hang()
      }
    }
  }

  /** The resolved options from `resolveReplay()` in src/replay.ts, or null when replay is off. */
  private fun replayConfig(value: Any?): ReplayRing.Config? {
    val options = value as? Map<*, *> ?: return null
    fun int(key: String) = (options[key] as? Number)?.toInt()
    return ReplayRing.Config(
      slotCount = int("frameCount") ?: return null,
      slotCapacity = int("slotCapacity") ?: return null,
      intervalMs = int("intervalMs") ?: return null,
      maxSize = int("maxSize") ?: return null,
      sdkVersion = options["sdkVersion"] as? String ?: ""
    )
  }
}
