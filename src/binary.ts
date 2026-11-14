import { decode, encode } from "./encoding.ts";
import { fail } from "./errors.ts";
import type { FieldType } from "./types.ts";

export interface TypeInfo {
  size: number;
  width: number;
  signed: boolean;
}

export const TYPES: Record<FieldType, TypeInfo> = {
  u32: { size: 4, width: 32, signed: false },
  i32: { size: 4, width: 32, signed: true },
  u16: { size: 2, width: 16, signed: false },
  i16: { size: 2, width: 16, signed: true },
  u8: { size: 1, width: 8, signed: false },
  i8: { size: 1, width: 8, signed: true },
  f32: { size: 4, width: 32, signed: false },
  utf16: { size: 0, width: 0, signed: false },
  string: { size: 0, width: 0, signed: false },
  compact: { size: 0, width: 32, signed: true },
  padding: { size: 0, width: 8, signed: false },
  i64: { size: 8, width: 64, signed: true },
  f64: { size: 8, width: 64, signed: false },
  group: { size: 0, width: 0, signed: false },
};

const INTEGER_TYPES = new Set<FieldType>(["u32", "i32", "u16", "i16", "u8", "i8", "compact"]);

export const isInteger = (type: FieldType) => INTEGER_TYPES.has(type);

export interface Text {
  text: string;
  wide: boolean;
}

export type Cell = number | bigint | Text;

export const cellInteger = (cell: Cell) => typeof cell === "number" ? cell : 0;

const SIGN = 0x80, FIRST_MORE = 0x40, FIRST_PAYLOAD = 0x3f, MORE = 0x80, PAYLOAD = 0x7f, LAST_SHIFT = 6 + 3 * 7;

export class Reader {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  take(count: number): Uint8Array {
    if (count > this.remaining)
      fail(`Truncated DAT at byte ${this.offset}`);
    return this.bytes.subarray(this.offset, this.offset += count);
  }

  uint(size: 1 | 2 | 4): number {
    const start = this.offset;
    this.take(size);
    return size === 1 ? this.view.getUint8(start) : size === 2 ? this.view.getUint16(start, true) : this.view.getUint32(start, true);
  }

  uint64(): bigint {
    const start = this.offset;
    this.take(8);
    return this.view.getBigUint64(start, true);
  }

  compact(): number {
    const next = () => {
      if (this.offset === this.bytes.length)
        fail("Truncated compact index");
      return this.bytes[this.offset++];
    };
    let byte = next();
    const negative = (byte & SIGN) !== 0;
    let magnitude = byte & FIRST_PAYLOAD;
    let continued = (byte & FIRST_MORE) !== 0;
    for (let shift = 6; continued; shift += 7) {
      byte = next();
      magnitude += (shift === LAST_SHIFT ? byte : byte & PAYLOAD) * 2 ** shift;
      continued = shift !== LAST_SHIFT && (byte & MORE) !== 0;
    }
    if (magnitude > 0x7fffffff + (negative ? 1 : 0))
      fail("Compact index overflow");
    return negative ? -magnitude : magnitude;
  }
}

export class Writer {
  private buffer = new Uint8Array(1 << 16);
  private view = new DataView(this.buffer.buffer);
  length = 0;

  private reserve(count: number): number {
    if (this.length + count > this.buffer.length) {
      const grown = new Uint8Array(Math.max(this.buffer.length * 2, this.length + count));
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
      this.view = new DataView(grown.buffer);
    }
    const start = this.length;
    this.length += count;
    return start;
  }

  bytes(data: Uint8Array): void {
    const start = this.reserve(data.length);
    this.buffer.set(data, start);
  }

  fill(byte: number, count: number): void {
    const start = this.reserve(count);
    this.buffer.fill(byte, start, start + count);
  }

  uint(value: number, size: 1 | 2 | 4): void {
    const start = this.reserve(size);
    if (size === 1)
      this.view.setUint8(start, value & 0xff);
    else if (size === 2)
      this.view.setUint16(start, value & 0xffff, true);
    else
      this.view.setUint32(start, value >>> 0, true);
  }

  uint64(value: bigint): void {
    const start = this.reserve(8);
    this.view.setBigUint64(start, BigInt.asUintN(64, value), true);
  }

  setUint32(offset: number, value: number): void {
    this.view.setUint32(offset, value >>> 0, true);
  }

  compact(value: number): void {
    let magnitude = Math.abs(value);
    const first = (value < 0 ? SIGN : 0) | (magnitude & FIRST_PAYLOAD);
    magnitude = Math.floor(magnitude / 64);
    this.uint(first | (magnitude ? FIRST_MORE : 0), 1);
    for (; magnitude; magnitude = Math.floor(magnitude / 128))
      this.uint((magnitude & PAYLOAD) | (magnitude > PAYLOAD ? MORE : 0), 1);
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

function readPadding(bytes: Uint8Array): number {
  if (!bytes.every(byte => byte === bytes[0]))
    fail("Nonuniform padding cannot be represented by one byte value");
  return bytes[0];
}

const readText = (reader: Reader, length: number, wide: boolean): Text =>
  ({ text: decode(reader.take(length), wide), wide });

function readNumber(reader: Reader, type: FieldType): number {
  const { size, width, signed } = TYPES[type];
  const bits = reader.uint(size as 1 | 2 | 4);
  return signed && bits >= 2 ** (width - 1) ? bits - 2 ** width : bits;
}

export function readCell(reader: Reader, type: FieldType, size: number): Cell {
  switch (type) {
    case "padding":
      return readPadding(reader.take(size));
    case "string": {
      const count = reader.compact();
      return count < 0 ? readText(reader, -count * 2, true) : readText(reader, count, false);
    }
    case "utf16": {
      const count = reader.uint(4) | 0;
      if (count < 0)
        fail("Negative UTF-16 byte length");
      return readText(reader, count, true);
    }
    case "compact":
      return reader.compact();
    case "i64":
      return BigInt.asIntN(64, reader.uint64());
    case "f64":
      return reader.uint64();
    default:
      return readNumber(reader, type);
  }
}

function writeString(writer: Writer, type: FieldType, value: Text): void {
  const wide = type === "utf16" || value.wide;
  const bytes = encode(value.text, wide);
  if (bytes.length > 0x7fffffff)
    fail("String too long");
  if (type === "utf16")
    writer.uint(bytes.length, 4);
  else if (!wide)
    writer.compact(bytes.length);
  else if (bytes.length === 0)
    fail("Empty UTF-16 string has no distinct on-disk encoding; use byte encoding");
  else
    writer.compact(-(bytes.length / 2));
  writer.bytes(bytes);
}

export function writeCell(writer: Writer, type: FieldType, cell: Cell, size: number): void {
  switch (type) {
    case "padding":
      return writer.fill(cell as number, size);
    case "string":
    case "utf16":
      return writeString(writer, type, cell as Text);
    case "compact":
      return writer.compact(cell as number);
    case "i64":
    case "f64":
      return writer.uint64(cell as bigint);
    default:
      return writer.uint(cell as number, TYPES[type].size as 1 | 2 | 4);
  }
}
