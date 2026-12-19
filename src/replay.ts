import type { BugSplatReplayOptions } from './BugsplatExpo.types';

/** The name BugSplat looks for among a report's files. */
export const REPLAY_FILE = 'replay.bsr';

// Limits of the replay.bsr format.
const HEADER_SIZE = 128;
const ENTRY_SIZE = 32;
const MAX_SLOTS = 120;
const MAX_TOTAL_SIZE = 16 * 1024 * 1024;

export interface ResolvedReplayOptions {
  intervalMs: number;
  frameCount: number;
  /** Bytes. */
  slotCapacity: number;
  maxSize: number;
}

function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const chosen = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, Math.round(chosen)));
}

function dataOffset(slotCount: number): number {
  return Math.ceil((HEADER_SIZE + ENTRY_SIZE * slotCount) / 4096) * 4096;
}

export function resolveReplay(
  value: boolean | BugSplatReplayOptions | undefined
): ResolvedReplayOptions | null {
  if (!value) {
    return null;
  }
  const options = value === true ? {} : value;
  const slotCapacity = clampInteger(options.slotCapacityKB, 96, 4, 1024) * 1024;
  let frameCount = clampInteger(options.frameCount, 20, 1, MAX_SLOTS);
  while (dataOffset(frameCount) + frameCount * slotCapacity > MAX_TOTAL_SIZE) {
    frameCount -= 1;
  }
  return {
    intervalMs: clampInteger(options.intervalMs, 1000, 100, 60_000),
    frameCount,
    slotCapacity,
    maxSize: clampInteger(options.maxSize, 640, 64, 4096),
  };
}

let warned = false;

export function warnReplayUnavailable(where: string): void {
  if (warned) {
    return;
  }
  warned = true;
  console.warn(`[@bugsplat/expo] Replay is not available ${where}. Reports are sent without it.`);
}

/** CRC-32, as in zlib. */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * The same recording with slots only as large as its largest frame. On disk every slot is 96 KB,
 * mostly empty, and reports posted from JavaScript aren't compressed. Returns null when there is
 * no frame.
 *
 * A frame's CRC covers its entry and its bytes but not its place in the file, so both are copied
 * as they are and only the header changes.
 */
export function compactReplay(recording: Uint8Array): Uint8Array | null {
  if (recording.length < HEADER_SIZE) {
    return null;
  }
  const input = new DataView(recording.buffer, recording.byteOffset, recording.byteLength);
  const slotCount = input.getUint32(16, true);
  const slotCapacity = input.getUint32(20, true);
  const offset = input.getUint32(32, true);

  // Slots fill in order, so the slots with a frame are the first ones.
  const lengths: number[] = [];
  for (let slot = 0; slot < slotCount; slot++) {
    const length = input.getUint32(HEADER_SIZE + slot * ENTRY_SIZE + 4, true);
    if (length === 0) {
      break;
    }
    lengths.push(length);
  }
  if (lengths.length === 0) {
    return null;
  }

  const capacity = Math.max(4096, Math.ceil(Math.max(...lengths) / 64) * 64);
  const newOffset = dataOffset(lengths.length);
  const result = new Uint8Array(newOffset + lengths.length * capacity);
  result.set(recording.subarray(0, HEADER_SIZE + lengths.length * ENTRY_SIZE));
  lengths.forEach((length, slot) => {
    const from = offset + slot * slotCapacity;
    result.set(recording.subarray(from, from + length), newOffset + slot * capacity);
  });

  const output = new DataView(result.buffer);
  output.setUint32(16, lengths.length, true);
  output.setUint32(20, capacity, true);
  output.setUint32(32, newOffset, true);
  output.setUint32(36, result.length, true);
  output.setUint32(HEADER_SIZE - 4, crc32(result.subarray(0, HEADER_SIZE - 4)), true);
  return result;
}
