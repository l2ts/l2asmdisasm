import type { Out } from "./fields.ts";
import type { RecordPlan } from "./plan.ts";
import type { Field, FieldType } from "./types.ts";

const ESCAPES: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

const NEEDS_ESCAPE = /["\\\x00-\x1f]/;

const quote = (text: string) => !NEEDS_ESCAPE.test(text) ? '"' + text + '"' : '"' + text.replace(/["\\\x00-\x1f]/g, c =>
  ESCAPES[c] ?? "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + '"';

function utf8Length(text: string): number {
  let length = text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x80)
      length += c >= 0x800 && (c < 0xd800 || c >= 0xe000) ? 2 : 1;
  }
  return length;
}

function exactValue(value: number): [bigint, bigint] {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const biased = Number((bits >> 52n) & 0x7ffn);
  const mantissa = (bits & 0xfffffffffffffn) | (biased ? 1n << 52n : 0n);
  const exponent = (biased || 1) - 1075;
  return exponent >= 0 ? [mantissa << BigInt(exponent), 1n] : [mantissa, 1n << BigInt(-exponent)];
}

function shortestDigits(value: number, type: FieldType): [string, number] {
  const split = (text: string): [string, number] => {
    const [mantissa, exponent] = text.split("e");
    return [mantissa.replace(".", ""), Number(exponent)];
  };
  if (type !== "f32")
    return split(value.toExponential());
  for (let precision = 1; ; precision++) {
    const text = value.toExponential(precision - 1);
    if (Math.fround(Number(text)) !== value)
      continue;
    const next = value.toExponential(precision);
    if (next[next.indexOf("e") - 1] !== "5")
      return split(text);
    break;
  }
  const [num, den] = exactValue(value);
  for (let precision = 1; ; precision++) {
    const [digits, exponent] = split(value.toExponential(precision - 1));
    const scale = exponent - precision + 1;
    const distance = (d: bigint) => {
      const [cn, cd] = scale >= 0 ? [d * 10n ** BigInt(scale), 1n] : [d, 10n ** BigInt(-scale)];
      const diff = cn * den - num * cd;
      return [diff < 0n ? -diff : diff, cd] as const;
    };
    const candidates = [0n, -1n, 1n]
      .map(delta => BigInt(digits) + delta)
      .filter(d => String(d).length === precision && Math.fround(Number(`${d}e${scale}`)) === value)
      .sort((a, b) => {
        const [da, ca] = distance(a), [db, cb] = distance(b);
        const order = da * cb - db * ca;
        return order !== 0n ? (order < 0n ? -1 : 1) : Number(a % 2n) - Number(b % 2n);
      });
    if (candidates.length)
      return [String(candidates[0]), exponent];
  }
}

const DOUBLE_ROUNDED_F32 = Math.fround(7.038530691851209e-26);

export function formatFloat(value: number, type: FieldType): string {
  if (type === "f32" && Math.abs(value) === DOUBLE_ROUNDED_F32)
    type = "f64";
  if (value === 0)
    return Object.is(value, -0) ? "-0.0" : "0";
  const sign = value < 0 ? "-" : "";
  const [digits, exponent] = shortestDigits(Math.abs(value), type);
  const scientific = digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "")
    + "e" + (exponent < 0 ? "-" : "+") + String(Math.abs(exponent)).padStart(2, "0");
  let fixed: string;
  if (exponent < 0)
    fixed = "0." + "0".repeat(-exponent - 1) + digits;
  else if (digits.length <= exponent + 1)
    fixed = BigInt(Math.abs(value)).toString();
  else
    fixed = digits.slice(0, exponent + 1) + "." + digits.slice(exponent + 1);
  return sign + (fixed.length <= scientific.length ? fixed : scientific);
}

const indent = (level: number) => " ".repeat(level * 2);

function write(value: Out, plan: RecordPlan | null, field: Field | null, level: number, expand = false): string {
  if (!(value instanceof Map) && !Array.isArray(value)) {
    if (typeof value === "string")
      return quote(value);
    if (typeof value === "number" && field && (field.type === "f32" || field.type === "f64"))
      return formatFloat(value, field.type);
    return String(value);
  }
  const object = value instanceof Map;
  const oneLine = !expand && field !== null && (object ? field.type !== "group" : !plan && value.length <= 8);
  let out = object ? "{" : "[";
  let first = true;
  const member = (child: Out, key: string | null, childPlan: RecordPlan | null, childField: Field | null) => {
    if (!first)
      out += ",";
    if (!oneLine)
      out += "\n" + indent(level + 1);
    else if (object || !first)
      out += " ";
    first = false;
    if (key !== null)
      out += quote(key) + ": ";
    out += write(child, childPlan, childField, level + 1);
  };
  if (object && plan) {
    plan.fields.forEach((planField, i) => {
      const key = plan.keys[i];
      const child = value.get(key);
      if (child === undefined)
        return;
      const length = plan.inferredCount(i, k => {
        const v = value.get(k);
        return Array.isArray(v) ? v.length : undefined;
      });
      if (length !== undefined && child === length)
        return;
      member(child, key, plan.groups[i], planField);
    });
  } else if (object)
    for (const key of [...value.keys()].sort())
      member(value.get(key)!, key, null, null);
  else
    for (const child of value)
      member(child, null, plan, field);
  if (!first) {
    if (!oneLine)
      out += "\n" + indent(level);
    else if (object)
      out += " ";
  }
  out += object ? "}" : "]";
  if (oneLine && !object && utf8Length(out) > 100)
    return write(value, plan, field, level, true);
  return out;
}

export class JsonWriter {
  private readonly depth: number;
  private readonly encoder = new TextEncoder();
  private buffer = new Uint8Array(1 << 16);
  private length = 0;
  private blocks = 0;
  private records = 0;

  constructor(blocks: number) {
    this.depth = blocks === 1 ? 0 : 2;
    if (this.depth)
      this.push('{\n  "blocks": [');
  }

  private push(text: string): void {
    for (;;) {
      const { read, written } = this.encoder.encodeInto(text, this.buffer.subarray(this.length));
      this.length += written;
      if (read === text.length)
        return;
      text = text.slice(read);
      const grown = new Uint8Array(Math.max(this.buffer.length * 2, this.length + text.length * 3));
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
  }

  beginBlock(): void {
    if (this.depth)
      this.push((this.blocks++ ? ",\n" : "\n") + indent(this.depth));
    this.push("[");
    this.records = 0;
  }

  record(record: Map<string, Out>, plan: RecordPlan): void {
    this.push((this.records++ ? ",\n" : "\n") + indent(this.depth + 1) + write(record, plan, null, this.depth + 1));
  }

  endBlock(): void {
    this.push((this.records ? "\n" + indent(this.depth) : "") + "]");
  }

  finish(): string {
    this.push(this.depth ? "\n  ]\n}\n" : "\n");
    return new TextDecoder().decode(this.buffer.subarray(0, this.length));
  }
}
