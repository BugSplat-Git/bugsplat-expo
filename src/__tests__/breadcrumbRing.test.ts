import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BreadcrumbRing } from '../breadcrumbRing';
import { readBsb } from './helpers/readBsb';

// The calls that made the golden files every BugSplat SDK is tested with.
const T0 = 1796650000000;
const golden = (name: string) =>
  readFileSync(join(__dirname, 'fixtures/bsb-golden', `${name}.bsb`));

function make(slotCount: number, slotSize: number, sdk: string, sdkVersion: string) {
  const ring = BreadcrumbRing.create({
    slotCount,
    slotSize,
    sdk,
    sdkVersion,
    startMs: T0,
    sessionId: Uint8Array.from({ length: 16 }, (_, i) => i),
  });
  const add = (atMs: number, level: number, category: string, message: string, data = '') =>
    ring.add({ timeMs: T0 + atMs, level, category, message, data });
  return { ring, add };
}

function makeRepeat() {
  const made = make(8, 128, 'unreal', '1.11.0');
  const shaders = '{"channel":"LogShaders"}';
  made.add(500, 1, 'ui', 'Clicked Retry');
  made.add(900, 1, 'ui', 'Clicked Retry');
  for (let i = 0; i < 120; i++) made.add(1000 + i * 16, 2, 'log', 'Shader not found', shaders);
  made.add(3000, 3, 'log', 'Shader not found', shaders);
  return made;
}

describe('BreadcrumbRing', () => {
  it('writes the golden files byte for byte', () => {
    expect(Buffer.from(make(4, 128, 'unity', '5.2.0').ring.bytes)).toEqual(golden('empty'));

    const basic = make(16, 256, 'unity', '5.2.0');
    basic.add(1000, 1, 'navigation', 'Scene loaded', '{"scene":"MainMenu"}');
    basic.add(4200, 1, '', 'Opened inventory');
    basic.add(5100, 2, 'log', 'Texture "sword_d" has no mipmaps');
    basic.add(6300, 2, 'store', 'Purchase failed ⚠ réseau', '{"sku":"gems_100","price":4.99,"retry":true}');
    basic.add(7400, 3, 'log', 'NullReferenceException: Object reference not set');
    expect(Buffer.from(basic.ring.bytes)).toEqual(golden('basic'));

    const wrapped = make(4, 128, 'unreal', '1.11.0');
    for (let i = 1; i <= 10; i++) wrapped.add(i * 1000, 1, 'default', `Checkpoint ${i}`);
    expect(Buffer.from(wrapped.ring.bytes)).toEqual(golden('wrapped'));

    const long = make(4, 128, 'native', '10.0.0');
    long.add(1000, 1, 'ab', 'é'.repeat(100), '{"dropped":true}');
    long.add(2000, 1, 'default', 'Short message', '{"note":"this data object is far too long to fit in what is left of a 128 byte slot"}');
    long.add(3000, 1, 'a-category-name-that-is-much-longer-than-the-sixty-four-bytes-the-format-allows', 'm');
    expect(Buffer.from(long.ring.bytes)).toEqual(golden('long'));
  });

  it('counts repeats as the golden file does', () => {
    // The golden file goes on with two entries written with folding turned off, which this writer
    // doesn't offer, so only the slots before them can be equal.
    const { ring } = makeRepeat();
    expect(Buffer.from(ring.bytes.subarray(192, 192 + 3 * 128))).toEqual(
      golden('repeat').subarray(192, 192 + 3 * 128)
    );
    expect(readBsb(ring.bytes).entries.map((e) => e.repeat)).toEqual([2, 120, 1]);
  });

  it('does not fold entries whose long categories differ only after the cut', () => {
    const { ring, add } = make(4, 256, 'expo', '1.0.0');
    add(0, 1, `${'c'.repeat(64)}-a`, 'm');
    add(1, 1, `${'c'.repeat(64)}-b`, 'm');
    add(2, 1, 'c'.repeat(64), 'm');
    expect(ring.written).toBe(3);
  });

  it('restores a whole file of the same size only', () => {
    const { ring, add } = make(4, 128, 'expo', '1.0.0');
    add(1, 1, 'ui', 'a');
    const restore = (bytes: Uint8Array) => BreadcrumbRing.restore(bytes, 4, 128);
    expect(restore(ring.bytes.slice())!.written).toBe(1);
    expect(restore(new Uint8Array(0))).toBeNull();
    expect(restore(ring.bytes.slice(0, 300))).toBeNull();
    expect(restore(new Uint8Array(ring.bytes.length))).toBeNull();
    expect(BreadcrumbRing.restore(ring.bytes.slice(), 2, 256)).toBeNull();
  });

  it('returns every range that changed', () => {
    const { ring, add } = make(4, 128, 'expo', '1.0.0');
    const file = ring.bytes.slice();
    for (const message of ['a', 'a', 'b', 'c', 'd', 'e', 'e']) {
      for (const [start, end] of add(1, 1, 'ui', message)) {
        file.set(ring.bytes.subarray(start, end), start);
      }
      expect(file).toEqual(ring.bytes);
    }
  });

  it('compacts to the same entries in a small file', () => {
    const { ring, add } = make(256, 2048, 'expo', '1.0.0');
    expect(ring.compact()).toBeNull();
    add(1, 1, 'ui', 'Opened settings', '{"tab":"privacy"}');
    add(2, 3, 'log', 'x'.repeat(300));
    add(3, 3, 'log', 'x'.repeat(300));
    const small = ring.compact()!;
    expect(small.length).toBe(192 + 2 * 384);
    expect(readBsb(small)).toEqual(readBsb(ring.bytes));
  });

  it('compacts a ring that wrapped, with entries of the largest size', () => {
    const { ring, add } = make(4, 2048, 'expo', '1.0.0');
    for (let i = 0; i < 7; i++) add(i, 1, 'log', `${i}${'é'.repeat(2000)}`);
    const read = readBsb(ring.compact()!);
    expect(read.entries.map((e) => e.message[0])).toEqual(['3', '4', '5', '6']);
    expect(read.entries[0]).toMatchObject({ flags: 1 });
  });
});
