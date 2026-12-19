import Foundation
import zlib

/// Writes `replay.bsr`, the ring of JPEG frames that BugSplat plays back. Every BugSplat SDK
/// writes the same format.
///
/// Little-endian: a 128-byte header, one 32-byte entry per slot, then the slots from a 4096-byte
/// boundary. A frame's bytes are written before its entry, and the entry's CRC covers both, so
/// if the app dies in between, a reader drops that one frame and keeps the others.
///
/// Not thread-safe.
final class ReplayRing {
  struct Config: Equatable {
    let slotCount: Int
    let slotCapacity: Int
    let intervalMs: Int
    let maxSize: Int
    let sdkVersion: String
  }

  private static let headerSize = 128
  private static let entrySize = 32

  let url: URL
  private let config: Config
  private let sessionID: UUID
  private let startMicros: Int64
  private let dataOffset: Int
  private var lengths: [Int]
  private var frames = 0
  private var file: FileHandle?

  /// Nothing is written until the first frame, so a run without frames leaves no file.
  init(url: URL, config: Config, sessionID: UUID, startMicros: Int64) {
    self.url = url
    self.config = config
    self.sessionID = sessionID
    self.startMicros = startMicros
    dataOffset = (Self.headerSize + Self.entrySize * config.slotCount + 4095) / 4096 * 4096
    lengths = Array(repeating: 0, count: config.slotCount)
  }

  /// Replaces the oldest frame. Returns false when the JPEG is larger than a slot.
  func add(jpeg: Data, width: Int, height: Int, timeMicros: Int64) throws -> Bool {
    guard !jpeg.isEmpty, jpeg.count <= config.slotCapacity else { return false }
    let file = try self.file ?? create()
    let number = frames + 1
    let slot = frames % config.slotCount

    var head = Data()
    head.append(little: UInt32(number * 2))
    head.append(little: UInt32(jpeg.count))
    var tail = Data()
    tail.append(little: UInt16(clamping: width))
    tail.append(little: UInt16(clamping: height))
    tail.append(little: timeMicros)
    tail.append(Data(count: 8))
    let crc = Self.crc(jpeg, Self.crc(tail, Self.crc(head)))

    var payload = jpeg
    if lengths[slot] > jpeg.count {
      payload.append(Data(count: lengths[slot] - jpeg.count))
    }
    try file.seek(toOffset: UInt64(dataOffset + slot * config.slotCapacity))
    try file.write(contentsOf: payload)

    var entry = head
    entry.append(little: crc)
    entry.append(tail)
    try file.seek(toOffset: UInt64(Self.headerSize + slot * Self.entrySize))
    try file.write(contentsOf: entry)

    lengths[slot] = jpeg.count
    frames = number
    return true
  }

  func close() {
    try? file?.close()
    file = nil
  }

  private func create() throws -> FileHandle {
    let totalSize = dataOffset + config.slotCount * config.slotCapacity
    var header = Data("BSREPLAY".utf8)
    header.append(little: UInt16(1))
    header.append(little: UInt16(0))
    for value in [Self.headerSize, config.slotCount, config.slotCapacity, Self.headerSize,
                  Self.entrySize, dataOffset, totalSize, 1 /* JPEG */, config.intervalMs] {
      header.append(little: UInt32(value))
    }
    header.append(little: UInt16(clamping: config.maxSize))
    header.append(little: UInt16(clamping: config.maxSize))
    header.append(little: UInt32(0))
    header.append(little: startMicros)
    header.append(Self.text("expo"))
    header.append(Self.text(config.sdkVersion))
    withUnsafeBytes(of: sessionID.uuid) { header.append(contentsOf: $0) }
    header.append(Data(count: 12))
    header.append(little: Self.crc(header))

    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try header.write(to: url)
    let file = try FileHandle(forWritingTo: url)
    try file.truncate(atOffset: UInt64(totalSize))
    self.file = file
    return file
  }

  /// A NUL-padded 16-byte field.
  private static func text(_ value: String) -> Data {
    var data = Data(value.utf8.prefix(15))
    data.append(Data(count: 16 - data.count))
    return data
  }

  private static func crc(_ data: Data, _ previous: UInt32 = 0) -> UInt32 {
    data.withUnsafeBytes { bytes in
      UInt32(crc32(uLong(previous), bytes.bindMemory(to: Bytef.self).baseAddress, uInt(bytes.count)))
    }
  }
}

private extension Data {
  mutating func append<T: FixedWidthInteger>(little value: T) {
    Swift.withUnsafeBytes(of: value.littleEndian) { append(contentsOf: $0) }
  }
}
