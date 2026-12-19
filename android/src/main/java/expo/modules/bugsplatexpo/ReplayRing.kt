package expo.modules.bugsplatexpo

import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.zip.CRC32

/**
 * Writes `replay.bsr`, the ring of JPEG frames that BugSplat plays back. Every BugSplat SDK
 * writes the same format.
 *
 * Little-endian: a 128-byte header, one 32-byte entry per slot, then the slots from a 4096-byte
 * boundary. A frame's bytes are written before its entry, and the entry's CRC covers both, so if
 * the app dies in between, a reader drops that one frame and keeps the others.
 *
 * Nothing is written until the first frame, so a run without frames leaves no file. Not
 * thread-safe.
 */
internal class ReplayRing(
  val file: File,
  private val config: Config,
  private val sessionId: UUID,
  private val startMicros: Long
) {
  data class Config(
    val slotCount: Int,
    val slotCapacity: Int,
    val intervalMs: Int,
    val maxSize: Int,
    val sdkVersion: String
  )

  private val dataOffset = (HEADER_SIZE + ENTRY_SIZE * config.slotCount + 4095) / 4096 * 4096
  private val lengths = IntArray(config.slotCount)
  private var frames = 0
  private var output: RandomAccessFile? = null

  /** Replaces the oldest frame. Returns false when the JPEG is larger than a slot. */
  fun add(jpeg: ByteArray, width: Int, height: Int, timeMicros: Long): Boolean {
    if (jpeg.isEmpty() || jpeg.size > config.slotCapacity) return false
    val out = output ?: create()
    val number = frames + 1
    val slot = frames % config.slotCount

    val entry = littleEndian(ENTRY_SIZE)
      .putInt(0, number * 2)
      .putInt(4, jpeg.size)
      .putShort(12, width.toShort())
      .putShort(14, height.toShort())
      .putLong(16, timeMicros)
    val crc = CRC32().apply {
      update(entry.array(), 0, 8)
      update(entry.array(), 12, ENTRY_SIZE - 12)
      update(jpeg)
    }
    entry.putInt(8, crc.value.toInt())

    out.seek(dataOffset + slot.toLong() * config.slotCapacity)
    out.write(jpeg.copyOf(maxOf(jpeg.size, lengths[slot])))
    out.seek(HEADER_SIZE + slot.toLong() * ENTRY_SIZE)
    out.write(entry.array())

    lengths[slot] = jpeg.size
    frames = number
    return true
  }

  fun close() {
    output?.close()
    output = null
  }

  private fun create(): RandomAccessFile {
    val totalSize = dataOffset + config.slotCount * config.slotCapacity
    val header = littleEndian(HEADER_SIZE)
    header.put("BSREPLAY".toByteArray())
    header.putShort(1).putShort(0)
    header.putInt(HEADER_SIZE).putInt(config.slotCount).putInt(config.slotCapacity)
    header.putInt(HEADER_SIZE).putInt(ENTRY_SIZE).putInt(dataOffset).putInt(totalSize)
    header.putInt(CONTENT_JPEG).putInt(config.intervalMs)
    header.putShort(config.maxSize.toShort()).putShort(config.maxSize.toShort()).putInt(0)
    header.putLong(startMicros)
    header.put(text("expo")).put(text(config.sdkVersion))
    val id = ByteBuffer.allocate(16)
      .putLong(sessionId.mostSignificantBits)
      .putLong(sessionId.leastSignificantBits)
    header.put(id.array())
    val crc = CRC32().apply { update(header.array(), 0, HEADER_SIZE - 4) }
    header.putInt(HEADER_SIZE - 4, crc.value.toInt())

    file.parentFile?.mkdirs()
    return RandomAccessFile(file, "rw").also {
      it.setLength(totalSize.toLong())
      it.write(header.array())
      output = it
    }
  }

  private companion object {
    const val HEADER_SIZE = 128
    const val ENTRY_SIZE = 32
    const val CONTENT_JPEG = 1

    fun littleEndian(size: Int): ByteBuffer = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN)

    /** A NUL-padded 16-byte field. */
    fun text(value: String): ByteArray = value.toByteArray().copyOf(15).copyOf(16)
  }
}
