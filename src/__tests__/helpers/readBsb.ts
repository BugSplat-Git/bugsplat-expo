import { crc32 } from 'node:zlib';

export interface ReadEntry {
  timeMs: number;
  lastTimeMs: number;
  repeat: number;
  level: string;
  category: string;
  message: string;
  data?: unknown;
  flags: number;
}

const LEVELS = ['debug', 'info', 'warning', 'error', 'fatal'];

/** Reads `breadcrumbs.bsb` by the rules of the format, apart from the SDK's writer. Throws on a bad CRC. */
export function readBsb(bytes: Uint8Array) {
  const b = Buffer.from(bytes);
  const check = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`bad ${what}`);
  };
  check(b.toString('latin1', 0, 8) === 'BSCRUMBS' && b.readUInt16LE(8) === 1, 'magic');
  check(b.readUInt32LE(124) === crc32(b.subarray(0, 124)), 'header crc');
  check(b.readUInt32LE(16) === 1 && b.readUInt32LE(28) === b.length, 'size');
  check(b.readUInt32LE(144) === crc32(b.subarray(128, 144)), 'lane crc');
  const [count, size, start] = [b.readUInt32LE(132), b.readUInt32LE(136), b.readUInt32LE(140)];
  check(size % 64 === 0 && size >= 128 && start + count * size === b.length, 'lane');

  const entries: (ReadEntry & { seq: number })[] = [];
  for (let i = 0; i < count; i++) {
    const slot = b.subarray(start + i * size, start + (i + 1) * size);
    const seq = slot.readUInt32LE(0);
    if (seq === 0) continue;
    const category = 40 + slot.readUInt16LE(30);
    const message = category + slot.readUInt16LE(32);
    const used = message + slot.readUInt16LE(34);
    check(slot.readUInt32LE(4) === crc32(slot.subarray(8, used), crc32(slot.subarray(0, 4))), 'slot crc');
    entries.push({
      seq,
      timeMs: Number(slot.readBigInt64LE(8)) / 1000,
      lastTimeMs: Number(slot.readBigInt64LE(16)) / 1000,
      repeat: slot.readUInt32LE(24),
      level: LEVELS[slot[28]!]!,
      flags: slot[29]!,
      category: slot.toString('utf8', 40, category),
      message: slot.toString('utf8', category, message),
      ...(used > message && { data: JSON.parse(slot.toString('utf8', message, used)) }),
    });
  }
  entries.sort((x, y) => x.seq - y.seq);
  const text = (from: number) => b.toString('utf8', from, from + 16).replace(/\0+$/, '');
  return { sdk: text(40), sdkVersion: text(56), entries: entries.map(({ seq: _seq, ...e }) => e) };
}
