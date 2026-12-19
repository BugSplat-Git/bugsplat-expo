import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { crc32 } from '../crc32';
import { compactReplay, resolveReplay } from '../replay';

interface Frame {
  seq: number;
  width: number;
  height: number;
  timeMicros: bigint;
  jpeg: Buffer;
}

/** Reads a recording the way BugSplat does, and fails on anything it would drop. */
function read(blob: Uint8Array) {
  const b = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  expect(b.toString('ascii', 0, 8)).toBe('BSREPLAY');
  expect(b.readUInt32LE(124)).toBe(crc32(b.subarray(0, 124)));
  expect(b.readUInt32LE(36)).toBe(b.length);
  const slotCount = b.readUInt32LE(16);
  const slotCapacity = b.readUInt32LE(20);
  const frames: Frame[] = [];
  for (let slot = 0; slot < slotCount; slot++) {
    const entry = b.subarray(128 + slot * 32, 160 + slot * 32);
    const seq = entry.readUInt32LE(0);
    if (seq === 0) continue;
    expect((seq / 2 - 1) % slotCount).toBe(slot);
    const from = b.readUInt32LE(32) + slot * slotCapacity;
    const jpeg = b.subarray(from, from + entry.readUInt32LE(4));
    expect(entry.readUInt32LE(8)).toBe(
      crc32(Buffer.concat([entry.subarray(0, 8), entry.subarray(12), jpeg]))
    );
    frames.push({
      seq,
      width: entry.readUInt16LE(12),
      height: entry.readUInt16LE(14),
      timeMicros: entry.readBigInt64LE(16),
      jpeg,
    });
  }
  frames.sort((x, y) => x.seq - y.seq);
  return { slotCount, slotCapacity, sdk: b.toString('ascii', 64, 68), frames };
}

// Five frames in a ring of three, written by both ReplayRing.swift and ReplayRing.kt: the files
// are byte for byte the same.
const recording = new Uint8Array(readFileSync(join(__dirname, 'fixtures/native-writer.bsr')));

describe('replay.bsr', () => {
  it('crc32 matches zlib', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('is written by the native recorders as BugSplat reads it', () => {
    const { sdk, frames } = read(recording);
    expect(sdk).toBe('expo');
    expect(frames.map((f) => f.seq)).toEqual([6, 8, 10]);
    expect(frames.map((f) => f.jpeg.length)).toEqual([702, 302, 1202]);
    expect(frames[0]).toMatchObject({ width: 296, height: 640, timeMicros: 1796688003000000n });
  });

  it('keeps every frame when compacted', () => {
    // The same frames in slots of 96 KB, as an app writes them.
    const capacity = 96 * 1024;
    const large = new Uint8Array(4096 + 3 * capacity);
    large.set(recording.subarray(0, 4096));
    for (let slot = 0; slot < 3; slot++) {
      large.set(recording.subarray(4096 + slot * 4096, 8192 + slot * 4096), 4096 + slot * capacity);
    }
    new DataView(large.buffer).setUint32(20, capacity, true);

    const compact = compactReplay(large)!;
    expect(compact.length).toBe(recording.length);
    expect(read(compact).frames).toEqual(read(recording).frames);
  });

  it('drops empty slots when compacted', () => {
    const partial = recording.slice();
    partial.fill(0, 128 + 32, 128 + 96);
    const compact = compactReplay(partial)!;
    const b = Buffer.from(compact.buffer);
    expect(b.readUInt32LE(16)).toBe(1);
    expect(compact.length).toBe(8192);
  });

  it('has nothing to send without a frame', () => {
    expect(compactReplay(new Uint8Array(0))).toBeNull();
    const empty = recording.slice();
    empty.fill(0, 128, 128 + 96);
    expect(compactReplay(empty)).toBeNull();
  });
});

describe('resolveReplay', () => {
  const defaults = { intervalMs: 1000, frameCount: 20, slotCapacity: 96 * 1024, maxSize: 640 };

  it('is off unless asked for', () => {
    expect(resolveReplay(undefined)).toBeNull();
    expect(resolveReplay(false)).toBeNull();
  });

  it('uses the defaults of the other SDKs', () => {
    expect(resolveReplay(true)).toEqual(defaults);
    expect(resolveReplay({})).toEqual(defaults);
    expect(resolveReplay({ intervalMs: NaN })).toEqual(defaults);
  });

  it('keeps options within their limits', () => {
    expect(resolveReplay({ intervalMs: 1, frameCount: 500, slotCapacityKB: 1, maxSize: 1 })).toEqual({
      intervalMs: 100,
      frameCount: 120,
      slotCapacity: 4096,
      maxSize: 64,
    });
    // At most 16 MiB.
    expect(resolveReplay({ frameCount: 120, slotCapacityKB: 1024 })!.frameCount).toBe(15);
  });
});
