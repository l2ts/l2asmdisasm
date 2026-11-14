import { fail } from "./errors.ts";

const CHUNK = 0x8000;

const isHigh = (unit: number) => unit >= 0xd800 && unit < 0xdc00;
const isLow = (unit: number) => unit >= 0xdc00 && unit < 0xe000;

function fromUnits(units: ArrayLike<number>): string {
  let text = "";
  for (let i = 0; i < units.length; i += CHUNK)
    text += String.fromCharCode(...Array.prototype.slice.call(units, i, i + CHUNK));
  return text;
}

export function decode(bytes: Uint8Array, wide: boolean): string {
  if (!wide)
    return fromUnits(bytes);
  if (bytes.length % 2)
    fail("Odd UTF-16LE byte length");
  const units = new Uint16Array(bytes.length / 2);
  for (let i = 0; i < units.length; i++)
    units[i] = bytes[i * 2] | bytes[i * 2 + 1] << 8;
  for (let i = 0; i < units.length; i++) {
    if (isHigh(units[i])) {
      if (!isLow(units[++i] ?? 0))
        fail("Invalid UTF-16 surrogate pair");
    } else if (isLow(units[i]))
      fail("Unpaired UTF-16 surrogate");
  }
  return fromUnits(units);
}

export function encode(text: string, wide: boolean): Uint8Array {
  const bytes = new Uint8Array(wide ? text.length * 2 : text.length);
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (!wide) {
      if (unit > 0xff)
        fail("Character cannot be represented as ISO-8859-1 string");
      bytes[i] = unit;
      continue;
    }
    if (isHigh(unit) ? !isLow(text.charCodeAt(i + 1)) : isLow(unit) && !isHigh(text.charCodeAt(i - 1)))
      fail("Invalid Unicode text: unpaired surrogate");
    bytes[i * 2] = unit;
    bytes[i * 2 + 1] = unit >> 8;
  }
  return bytes;
}
