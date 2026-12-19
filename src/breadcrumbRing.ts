import { crc32 } from './crc32';

const HEADER_SIZE = 128;
const LANE_ENTRY_SIZE = 32;
const SLOTS_OFFSET = 192;
const SLOT_HEADER_SIZE = 40;
const MIN_SLOT_SIZE = 128;
const MAX_CATEGORY_BYTES = 64;
const FLAG_MESSAGE_TRUNCATED = 0x01;
const FLAG_DATA_DROPPED = 0x02;

/** Where the lane entry keeps the number of entries written. */
const WRITTEN_OFFSET = HEADER_SIZE + 20;

export interface RingEntry {
  timeMs: number;
  /** 0 debug, 1 info, 2 warning, 3 error, 4 fatal. */
  level: number;
  category: string;
  message: string;
  /** A compact JSON object, or empty. */
  data: string;
}

export interface RingOptions {
  slotCount: number;
  slotSize: number;
  sdk: string;
  sdkVersion: string;
  startMs: number;
  /** 16 bytes. Zeros when left out. */
  sessionId?: Uint8Array;
}

const encoder = new TextEncoder();

/** At most `max` bytes of `bytes`, cut between two UTF-8 characters. */
function cut(bytes: Uint8Array, max: number): Uint8Array {
  if (bytes.length <= max) {
    return bytes;
  }
  let end = max;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.subarray(0, end);
}

function setMicros(view: DataView, offset: number, timeMs: number): void {
  // Microseconds since 1970 stay below 2^53. Not every engine has setBigInt64.
  const micros = Math.round(timeMs * 1000);
  view.setUint32(offset, micros % 2 ** 32, true);
  view.setUint32(offset + 4, Math.floor(micros / 2 ** 32), true);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * `breadcrumbs.bsb`, the ring of entries that BugSplat shows as breadcrumbs. Every BugSplat SDK
 * writes the same format.
 *
 * Little-endian: a 128-byte header, the 32-byte entry of the one lane, then its slots from byte
 * 192. Entry k is in slot (k - 1) % slotCount. A slot holds 2k, a CRC over that number and the
 * rest of the entry, the first and the latest time, the repeat count, the level, flags, then the
 * category, message and data. If the app dies while a slot is written, a reader drops that one
 * entry and keeps the others.
 */
export class BreadcrumbRing {
  private readonly view: DataView;

  private constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  static create(options: RingOptions): BreadcrumbRing {
    const { slotCount, slotSize } = options;
    const bytes = new Uint8Array(SLOTS_OFFSET + slotCount * slotSize);
    const ring = new BreadcrumbRing(bytes);
    const { view } = ring;
    bytes.set(encoder.encode('BSCRUMBS'));
    view.setUint16(8, 1, true);
    view.setUint32(12, HEADER_SIZE, true);
    view.setUint32(16, 1, true);
    view.setUint32(20, HEADER_SIZE, true);
    view.setUint32(24, LANE_ENTRY_SIZE, true);
    view.setUint32(28, bytes.length, true);
    setMicros(view, 32, options.startMs);
    bytes.set(encoder.encode(options.sdk).subarray(0, 16), 40);
    bytes.set(encoder.encode(options.sdkVersion).subarray(0, 16), 56);
    if (options.sessionId) {
      bytes.set(options.sessionId, 72);
    }
    view.setUint32(124, crc32(bytes.subarray(0, 124)), true);

    view.setUint32(HEADER_SIZE, 1, true);
    view.setUint32(HEADER_SIZE + 4, slotCount, true);
    view.setUint32(HEADER_SIZE + 8, slotSize, true);
    view.setUint32(HEADER_SIZE + 12, SLOTS_OFFSET, true);
    view.setUint32(HEADER_SIZE + 16, crc32(bytes.subarray(HEADER_SIZE, HEADER_SIZE + 16)), true);
    return ring;
  }

  /**
   * Continues a ring that `create` made with the same slots in this run, before a JavaScript
   * reload. Returns null when the file isn't whole, for example because the disk was full.
   */
  static restore(bytes: Uint8Array, slotCount: number, slotSize: number): BreadcrumbRing | null {
    if (bytes.length !== SLOTS_OFFSET + slotCount * slotSize) {
      return null;
    }
    const ring = new BreadcrumbRing(bytes);
    const { view } = ring;
    const valid =
      view.getUint32(124, true) === crc32(bytes.subarray(0, 124)) &&
      view.getUint32(HEADER_SIZE + 16, true) ===
        crc32(bytes.subarray(HEADER_SIZE, HEADER_SIZE + 16)) &&
      ring.slotCount === slotCount &&
      ring.slotSize === slotSize;
    return valid ? ring : null;
  }

  get written(): number {
    return this.view.getUint32(WRITTEN_OFFSET, true);
  }

  private get slotCount(): number {
    return this.view.getUint32(HEADER_SIZE + 4, true);
  }

  private get slotSize(): number {
    return this.view.getUint32(HEADER_SIZE + 8, true);
  }

  /**
   * Adds an entry, or only counts it when it equals the latest one. Returns the offsets of the
   * byte ranges that changed, in the order to write them.
   */
  add(entry: RingEntry): [start: number, end: number][] {
    const { slotCount, slotSize, written, view } = this;
    const category = cut(encoder.encode(entry.category), MAX_CATEGORY_BYTES);
    const fullMessage = encoder.encode(entry.message);
    let room = slotSize - SLOT_HEADER_SIZE - category.length;
    const message = cut(fullMessage, room);
    room -= message.length;
    let data = encoder.encode(entry.data);
    let flags = 0;
    if (message.length < fullMessage.length) {
      flags |= FLAG_MESSAGE_TRUNCATED;
    }
    if (data.length > 0 && (flags !== 0 || data.length > room)) {
      data = new Uint8Array(0);
      flags |= FLAG_DATA_DROPPED;
    }

    const slot = new Uint8Array(slotSize);
    const slotView = new DataView(slot.buffer);
    slot[28] = entry.level;
    slot[29] = flags;
    slotView.setUint16(30, category.length, true);
    slotView.setUint16(32, message.length, true);
    slotView.setUint16(34, data.length, true);
    slot.set(category, SLOT_HEADER_SIZE);
    slot.set(message, SLOT_HEADER_SIZE + category.length);
    slot.set(data, SLOT_HEADER_SIZE + category.length + message.length);
    const used = SLOT_HEADER_SIZE + category.length + message.length + data.length;

    // Only whole entries fold: one that lost text can look like another that lost different text.
    // A category has no flag for that, so any that is long enough to have been cut counts as cut.
    const lastStart = SLOTS_OFFSET + ((written - 1) % slotCount) * slotSize;
    const folds =
      written > 0 &&
      flags === 0 &&
      category.length + 3 < MAX_CATEGORY_BYTES &&
      sameBytes(this.bytes.subarray(lastStart + 28, lastStart + slotSize), slot.subarray(28));

    const number = folds ? written : written + 1;
    const start = SLOTS_OFFSET + ((number - 1) % slotCount) * slotSize;
    slotView.setUint32(0, number * 2, true);
    if (folds) {
      slot.set(this.bytes.subarray(start + 8, start + 16), 8);
      slotView.setUint32(24, view.getUint32(start + 24, true) + 1, true);
    } else {
      setMicros(slotView, 8, entry.timeMs);
      slotView.setUint32(24, 1, true);
    }
    setMicros(slotView, 16, entry.timeMs);
    slotView.setUint32(4, crc32(slot.subarray(8, used), crc32(slot.subarray(0, 4))), true);
    this.bytes.set(slot, start);
    if (folds) {
      return [[start, start + slotSize]];
    }
    view.setUint32(WRITTEN_OFFSET, number, true);
    return [
      [start, start + slotSize],
      [WRITTEN_OFFSET, WRITTEN_OFFSET + 4],
    ];
  }

  /**
   * The same entries in a file only as large as they need, or null when there are none. The full
   * file is 512 KB, mostly empty, and reports posted from JavaScript aren't compressed.
   */
  compact(): Uint8Array | null {
    const { slotSize, view } = this;
    const count = Math.min(this.written, this.slotCount);
    if (count === 0) {
      return null;
    }
    let used = MIN_SLOT_SIZE;
    for (let slot = 0; slot < count; slot++) {
      const start = SLOTS_OFFSET + slot * slotSize;
      const text =
        view.getUint16(start + 30, true) +
        view.getUint16(start + 32, true) +
        view.getUint16(start + 34, true);
      used = Math.max(used, SLOT_HEADER_SIZE + text);
    }
    const newSize = Math.ceil(used / 64) * 64;

    const result = new Uint8Array(SLOTS_OFFSET + count * newSize);
    result.set(this.bytes.subarray(0, SLOTS_OFFSET));
    for (let slot = 0; slot < count; slot++) {
      const start = SLOTS_OFFSET + slot * slotSize;
      result.set(this.bytes.subarray(start, start + newSize), SLOTS_OFFSET + slot * newSize);
    }
    const output = new DataView(result.buffer);
    output.setUint32(28, result.length, true);
    output.setUint32(124, crc32(result.subarray(0, 124)), true);
    output.setUint32(HEADER_SIZE + 4, count, true);
    output.setUint32(HEADER_SIZE + 8, newSize, true);
    output.setUint32(HEADER_SIZE + 16, crc32(result.subarray(HEADER_SIZE, HEADER_SIZE + 16)), true);
    return result;
  }
}
