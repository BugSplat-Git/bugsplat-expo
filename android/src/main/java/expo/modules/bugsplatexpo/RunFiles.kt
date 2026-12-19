package expo.modules.bugsplatexpo

import android.content.Context
import android.os.Build
import java.io.File

/**
 * A file that each run records into, such as its replay: one folder per run, named by its start
 * time, in the app's no-backup folder.
 *
 * On Android 12 and later, bugsplat-android sends a native crash at the next launch. It reads the
 * attachment paths the crashed run registered, or the current run's when it can't tell which run
 * crashed. So a run records into its `live` folder and registers the path one level up, where
 * there is no file until a later launch moves it there. The current run's file can then never go
 * out with an earlier crash.
 */
internal class RunFiles(private val folder: String, private val fileName: String) {
  class Run(
    /** The file to record into. */
    val live: File,
    /** The path to attach to native crashes. Crashpad (Android 11 and earlier) reads it at crash time. */
    val attachmentPath: String
  )

  private fun root(context: Context) = File(context.noBackupFilesDir, "bugsplat-expo/$folder")

  private fun live(run: File) = File(run, "live/$fileName")

  /** Call once per process, before bugsplat-android starts. */
  fun newRun(context: Context): Run {
    val root = root(context)
    val earlier = root.listFiles().orEmpty().sortedByDescending { it.name }
    val keep = if (SENT_AT_NEXT_LAUNCH) MAX_EARLIER_RUNS else 0
    earlier.take(keep).forEach { run ->
      live(run).takeIf { it.isFile }?.renameTo(File(run, fileName))
    }
    earlier.drop(keep).forEach { it.deleteRecursively() }

    val run = File(root, System.currentTimeMillis().toString())
    val attachment = if (SENT_AT_NEXT_LAUNCH) File(run, fileName) else live(run)
    return Run(live(run), attachment.path)
  }

  fun removeAll(context: Context) {
    root(context).deleteRecursively()
  }

  companion object {
    val replay = RunFiles("replay", "replay.bsr")
    val breadcrumbs = RunFiles("breadcrumbs", "breadcrumbs.bsb")

    /** A report that can't be sent is tried again at later launches, so a few runs are kept. */
    private const val MAX_EARLIER_RUNS = 5

    private val SENT_AT_NEXT_LAUNCH = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
  }
}
