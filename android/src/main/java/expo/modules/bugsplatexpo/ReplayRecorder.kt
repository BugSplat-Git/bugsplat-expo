package expo.modules.bugsplatexpo

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import com.facebook.react.views.modal.ReactModalHostView
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.FutureTask

/**
 * Where recordings are kept: one folder per run, named by its start time, in the app's no-backup
 * folder.
 *
 * On Android 12 and later, bugsplat-android sends a native crash at the next launch. It reads the
 * attachment paths the crashed run registered, or the current run's when it can't tell which run
 * crashed. So a run records into its `live` folder and registers the path one level up, where
 * there is no file until a later launch moves it there. The current run's recording can then
 * never go out with an earlier crash.
 */
internal object ReplayStorage {
  const val FILE_NAME = "replay.bsr"

  /** A report that can't be sent is tried again at later launches, so a few runs are kept. */
  private const val MAX_EARLIER_RUNS = 5

  private val sentAtNextLaunch = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

  class Run(folder: File) {
    private val file = File(folder, FILE_NAME)
    val live = File(folder, "live/$FILE_NAME")

    /** The path to attach to native crashes. Crashpad (Android 11 and earlier) reads it at crash time. */
    val attachmentPath: String = (if (sentAtNextLaunch) file else live).path

    fun finish() {
      if (live.isFile) live.renameTo(file)
    }
  }

  private fun root(context: Context) = File(context.noBackupFilesDir, "bugsplat-expo/replay")

  /** Call once per process, before bugsplat-android starts. */
  fun newRun(context: Context): Run {
    val root = root(context)
    val earlier = root.listFiles().orEmpty().sortedByDescending { it.name }
    val keep = if (sentAtNextLaunch) MAX_EARLIER_RUNS else 0
    earlier.take(keep).forEach { Run(it).finish() }
    earlier.drop(keep).forEach { it.deleteRecursively() }
    return Run(File(root, System.currentTimeMillis().toString()))
  }

  fun removeAll(context: Context) {
    root(context).deleteRecursively()
  }
}

/**
 * Takes a screenshot of the app every interval and keeps the latest in a [ReplayRing].
 *
 * One per process: a JavaScript reload creates a new module, and the recording continues in the
 * same file. The main thread only looks up the windows to copy; PixelCopy, encoding and writing
 * run on a thread of their own.
 */
internal object ReplayRecorder {
  private const val TAG = "BugsplatExpo"

  private class Layer(val window: Window, val bounds: Rect)

  private val main = Handler(Looper.getMainLooper())
  private val worker by lazy {
    Handler(HandlerThread("BugSplatReplay", android.os.Process.THREAD_PRIORITY_BACKGROUND).apply { start() }.looper)
  }

  /** Set while replay is on. The worker thread is only started then. */
  private var run: ReplayStorage.Run? = null

  // Worker thread only.
  private var activity: () -> Activity? = { null }
  private var config: ReplayRing.Config? = null
  private var ring: ReplayRing? = null
  private var previous: ByteArray? = null
  private var recording = false
  private var busy = false

  // `generation` changes on every pause, so a screenshot taken before a pause and still being
  // encoded is dropped.
  private val lock = Any()
  private var paused = false
  private var generation = 0

  /** Returns the path to attach to native crashes. Call before bugsplat-android starts. */
  @Synchronized
  fun prepare(context: Context): String {
    val current = run ?: ReplayStorage.newRun(context).also { run = it }
    return current.attachmentPath
  }

  /** Replay is off: deletes every recording. */
  @Synchronized
  fun disable(context: Context) {
    if (run != null) {
      run = null
      onWorker {
        recording = false
        worker.removeCallbacks(tick)
        ring?.close()
        ring = null
        config = null
      }
    }
    ReplayStorage.removeAll(context)
  }

  @Synchronized
  fun start(newConfig: ReplayRing.Config, currentActivity: () -> Activity?) {
    val file = run?.live ?: return
    worker.post {
      activity = currentActivity
      if (config != newConfig) {
        ring?.close()
        file.delete()
        ring = ReplayRing(file, newConfig, UUID.randomUUID(), System.currentTimeMillis() * 1000)
        previous = null
        config = newConfig
      }
      recording = true
      restartTimer()
    }
  }

  /**
   * Stops recording and forgets a pause. For a new JavaScript runtime, which hasn't called
   * `init()` or `pauseReplay()` yet.
   */
  @Synchronized
  fun reset() {
    synchronized(lock) {
      paused = false
      generation++
    }
    if (run == null) return
    worker.post {
      recording = false
      worker.removeCallbacks(tick)
    }
  }

  fun pause() {
    synchronized(lock) {
      paused = true
      generation++
    }
  }

  @Synchronized
  fun resume() {
    synchronized(lock) {
      if (!paused) return
      paused = false
    }
    if (run == null) return
    // A full interval passes before the next screenshot.
    worker.post { if (recording) restartTimer() }
  }

  /** This run's recording, or null before its first frame. */
  fun read(): ByteArray? = onWorker {
    ring?.file?.takeIf { it.isFile }?.readBytes()
  }

  private fun <T> onWorker(block: () -> T): T =
    FutureTask(block).also { worker.post(it) }.get()

  /** Null while paused. */
  private fun activeGeneration(): Int? = synchronized(lock) { if (paused) null else generation }

  private val tick = object : Runnable {
    override fun run() {
      val interval = config?.intervalMs ?: return
      worker.postDelayed(this, interval.toLong())
      capture()
    }
  }

  private fun restartTimer() {
    worker.removeCallbacks(tick)
    config?.let { worker.postDelayed(tick, it.intervalMs.toLong()) }
  }

  private fun capture() {
    val maxSize = config?.maxSize ?: return
    val generation = activeGeneration() ?: return
    if (busy) return
    busy = true
    val time = System.currentTimeMillis() * 1000
    val currentActivity = activity
    main.post {
      val layers = try {
        currentActivity()?.let { visibleLayers(it) }
      } catch (e: Exception) {
        Log.w(TAG, "Replay could not find the app's windows", e)
        null
      }
      worker.post {
        if (layers == null) {
          busy = false
        } else {
          copy(layers, maxSize) { frame ->
            // Checked again, because a window can become secure while it is being copied.
            main.post {
              val secure = isSecure(layers.map { it.window })
              worker.post {
                busy = false
                if (frame != null && !secure) store(frame, time, generation)
              }
            }
          }
        }
      }
    }
  }

  private fun isSecure(windows: List<Window>): Boolean =
    windows.any { it.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0 }

  /**
   * The activity's window, then the windows of open React Native modals, which are dialogs. Null
   * when there is nothing to take: no window yet, the app in the background, or a window marked
   * FLAG_SECURE, which PixelCopy would copy all the same.
   */
  private fun visibleLayers(activity: Activity): List<Layer>? {
    val root = activity.window?.peekDecorView() ?: return null
    if (root.windowVisibility != View.VISIBLE || root.width == 0 || root.height == 0) return null

    val windows = mutableListOf(activity.window)
    findModals(root, windows)
    if (isSecure(windows)) return null

    val origin = IntArray(2).also { root.getLocationOnScreen(it) }
    return windows.map { window ->
      val view = window.decorView
      val at = IntArray(2).also { view.getLocationOnScreen(it) }
      val left = at[0] - origin[0]
      val top = at[1] - origin[1]
      Layer(window, Rect(left, top, left + view.width, top + view.height))
    }
  }

  private fun findModals(view: View, windows: MutableList<Window>) {
    if (view is ReactModalHostView) {
      val window = view.dialog?.takeIf { it.isShowing }?.window ?: return
      val decor = window.peekDecorView() ?: return
      if (decor.width == 0 || decor.height == 0) return
      windows.add(window)
      findModals(decor, windows)
    } else if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        findModals(view.getChildAt(i), windows)
      }
    }
  }

  /** Copies the layers into one bitmap, or passes null when any of them can't be copied. */
  private fun copy(layers: List<Layer>, maxSize: Int, done: (Bitmap?) -> Unit) {
    val full = layers.first().bounds
    val scale = minOf(1f, maxSize.toFloat() / maxOf(full.width(), full.height()))
    fun scaled(value: Int) = maxOf(1, Math.round(value * scale))

    val frame = Bitmap.createBitmap(scaled(full.width()), scaled(full.height()), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(frame)

    fun next(index: Int) {
      if (index == layers.size) {
        done(frame)
        return
      }
      val layer = layers[index]
      // PixelCopy scales to the size of the bitmap.
      val target = if (index == 0) frame else Bitmap.createBitmap(
        scaled(layer.bounds.width()), scaled(layer.bounds.height()), Bitmap.Config.ARGB_8888)
      try {
        PixelCopy.request(layer.window, target, { result ->
          if (result != PixelCopy.SUCCESS) {
            done(null)
          } else {
            if (index > 0) {
              canvas.drawBitmap(target, layer.bounds.left * scale, layer.bounds.top * scale, null)
            }
            next(index + 1)
          }
        }, worker)
      } catch (e: IllegalArgumentException) {
        // The window has no surface yet, or lost it since it was looked up.
        done(null)
      }
    }
    next(0)
  }

  private fun store(frame: Bitmap, time: Long, generation: Int) {
    val capacity = config?.slotCapacity ?: return
    var jpeg = encode(frame, 60)
    if (jpeg.size > capacity) {
      jpeg = encode(frame, 30)
    }
    if (jpeg.contentEquals(previous) || activeGeneration() != generation) return
    try {
      if (ring?.add(jpeg, frame.width, frame.height, time) == true) {
        previous = jpeg
      }
    } catch (e: java.io.IOException) {
      Log.w(TAG, "Replay stopped", e)
      ring = null
      recording = false
      worker.removeCallbacks(tick)
    }
  }

  private fun encode(frame: Bitmap, quality: Int): ByteArray =
    ByteArrayOutputStream().also { frame.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
}
