package expo.modules.bugsplatexpo

import android.content.Context
import android.util.Log
import java.io.IOException
import java.io.RandomAccessFile

/**
 * This run's `breadcrumbs.bsb`. src/breadcrumbRing.ts lays out its bytes; this only writes them to
 * disk, at once, so an entry added right before a crash is in the report.
 *
 * One per process: after a JavaScript reload, the new runtime reads the file and continues it.
 */
internal object BreadcrumbFile {
  private var run: RunFiles.Run? = null
  private var output: RandomAccessFile? = null

  /** Returns the path to attach to native crashes. Call before bugsplat-android starts. */
  @Synchronized
  fun prepare(context: Context): String {
    val current = run ?: RunFiles.breadcrumbs.newRun(context).also { run = it }
    return current.attachmentPath
  }

  /** Breadcrumbs are off: deletes every run's file. */
  @Synchronized
  fun disable(context: Context) {
    close()
    RunFiles.breadcrumbs.removeAll(context)
  }

  /** This run's entries, or null before the first one. */
  @Synchronized
  fun read(): ByteArray? = run?.live?.takeIf { it.isFile }?.readBytes()

  @Synchronized
  fun write(offset: Int, bytes: ByteArray) {
    val file = run?.live ?: return
    try {
      file.parentFile?.mkdirs()
      val out = output ?: RandomAccessFile(file, "rw").also { output = it }
      out.seek(offset.toLong())
      out.write(bytes)
    } catch (e: IOException) {
      Log.w("BugsplatExpo", "Breadcrumbs are no longer written to disk", e)
      close()
    }
  }

  private fun close() {
    output?.close()
    output = null
    run = null
  }
}
