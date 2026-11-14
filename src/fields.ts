import { TYPES, type Cell, type Text } from "./binary.ts";
import { fail, LocatedError } from "./errors.ts";
import { at, bigInteger, boolean, has, integer, MAX_VALUES, object, string, withLocation, type JsonNode } from "./json.ts";
import type { Field, FieldType, NameTable } from "./types.ts";

export type Out = number | string | boolean | Out[] | Map<string, Out>;

const UINT32_MAX = 0xffffffff;
const scratch = new DataView(new ArrayBuffer(8));

function floatFromBits(type: FieldType, bits: number | bigint): number {
  if (type === "f32") {
    scratch.setUint32(0, Number(bits));
    return scratch.getFloat32(0);
  }
  scratch.setBigUint64(0, BigInt(bits));
  return scratch.getFloat64(0);
}

function bitsFromFloat(type: FieldType, value: number): number | bigint {
  if (type === "f32") {
    scratch.setFloat32(0, value);
    return scratch.getUint32(0);
  }
  scratch.setFloat64(0, value);
  return scratch.getBigUint64(0);
}

function idListJson(text: string): Out {
  if (!text)
    return [];
  const tokens = text.split(",");
  if (tokens.length > MAX_VALUES || !tokens.every(token => /^(0|[1-9][0-9]*)$/.test(token) && Number(token) <= UINT32_MAX))
    return text;
  return tokens.map(Number);
}

function uint32(node: JsonNode, what: string): number {
  const n = withLocation(node, () => bigInteger(node));
  if (n < 0n || n > BigInt(UINT32_MAX))
    throw new LocatedError(`${what} must be in [0, 4294967295]`, node.start);
  return Number(n);
}

function idListText(ids: Extract<JsonNode, { kind: "array" }>): string {
  if (ids.items.length > MAX_VALUES)
    fail("ID list exceeds 100000 values");
  return ids.items.map(item => uint32(item, "ID")).join(",");
}

const defaultTerminated = (field: Field, text: string) => field.terminated ?? (field.type === "string" && text !== "");

const defaultWide = (field: Field, text: string, terminated: boolean) =>
  field.type === "utf16" || (field.wide && (text !== "" || terminated));

function encodeString(cell: Text, field: Field): Out {
  let text = cell.text;
  const terminated = text.endsWith("\0");
  if (terminated)
    text = text.slice(0, -1);
  const sameEncoding = cell.wide === defaultWide(field, text, terminated);
  const sameTermination = terminated === defaultTerminated(field, text);
  const content = field.format === "id-list" ? idListJson(text) : text;
  if (sameEncoding && sameTermination)
    return content;
  const result = new Map<string, Out>([["value", content]]);
  if (!sameEncoding)
    result.set("encoding", cell.wide ? "utf16" : "byte");
  if (!sameTermination)
    result.set("terminated", terminated);
  return result;
}

function encodeFloat(bits: number | bigint, type: FieldType): Out {
  const value = floatFromBits(type, bits);
  if (Number.isFinite(value))
    return value;
  return new Map([["bits", `0x${bits.toString(16).toUpperCase()}`]]);
}

export function encodeField(cell: Cell, field: Field, names: NameTable | null): Out {
  if (field.format === "name-ref" && names && typeof cell === "number" && cell >>> 0 < names.length) {
    const index = cell >>> 0;
    return new Map<string, Out>([["index", index], ["value", names[index]]]);
  }
  switch (field.type) {
    case "string":
    case "utf16":
      return encodeString(cell as Text, field);
    case "f32":
    case "f64":
      return encodeFloat(cell as number | bigint, field.type);
    case "i64":
      return cell.toString();
    default:
      return cell as number;
  }
}

const utf16Encoding = (node: JsonNode) => {
  const encoding = string(node);
  if (encoding !== "byte" && encoding !== "utf16")
    fail("string encoding must be byte or utf16");
  return encoding === "utf16";
};

function decodeString(node: JsonNode, field: Field): Text {
  const overridden = node.kind === "object";
  const content = overridden ? at(node, "value") : node;
  let text = withLocation(content, () =>
    field.format === "id-list" && content.kind === "array" ? idListText(content) : string(content));
  let terminated = defaultTerminated(field, text);
  if (overridden) {
    object(node, field.type === "utf16" ? ["value", "terminated"] : ["value", "encoding", "terminated"]);
    if (has(node, "terminated")) {
      const value = at(node, "terminated");
      terminated = withLocation(value, () => boolean(value));
    }
  }
  let wide = defaultWide(field, text, terminated);
  if (overridden && has(node, "encoding")) {
    const value = at(node, "encoding");
    wide = withLocation(value, () => utf16Encoding(value));
  }
  if (terminated)
    text += "\0";
  return { text, wide };
}

function decodeFloatBits(node: JsonNode, type: FieldType): number | bigint {
  let digits = string(node);
  if (digits.startsWith("0x") || digits.startsWith("0X"))
    digits = digits.slice(2);
  if (!/^[0-9a-fA-F]+$/.test(digits) || digits.replace(/^0+/, "").length > 16)
    fail(`Invalid or out-of-range integer '${digits}'`);
  const bits = BigInt("0x" + digits);
  if (type === "f32" && bits > BigInt(UINT32_MAX))
    fail("f32 bits overflow");
  const result = type === "f32" ? Number(bits) : bits;
  if (Number.isFinite(floatFromBits(type, result)))
    fail("bits is reserved for non-finite floats");
  return result;
}

function decodeFloat(node: JsonNode, type: FieldType): number | bigint {
  if (node.kind === "object") {
    object(node, ["bits"]);
    const bits = at(node, "bits");
    return withLocation(bits, () => decodeFloatBits(bits, type));
  }
  if (node.kind !== "number")
    fail("Expected JSON number");
  const value = node.integer ? Number(node.text) + 0 : Number(node.text);
  if (!Number.isFinite(value) || (type === "f32" && !Number.isFinite(Math.fround(value))))
    fail("Float overflow");
  return bitsFromFloat(type, value);
}

const RANGES = new Map(Object.entries(TYPES).map(([type, { signed, width }]) =>
  [type, [signed ? -(2 ** (width - 1)) : 0, 2 ** (signed ? width - 1 : width) - 1]]));

function decodeInteger(node: JsonNode, type: FieldType): number {
  const n = integer(node);
  const [minimum, maximum] = RANGES.get(type)!;
  if (n < minimum || n > maximum)
    fail("Integer field overflow");
  return n;
}

function decodeInt64(node: JsonNode): bigint {
  if (node.kind !== "string")
    fail("i64 requires a decimal string");
  const text = node.value;
  const value = /^-?[0-9]+$/.test(text) ? BigInt(text) : undefined;
  if (value === undefined || value !== BigInt.asIntN(64, value))
    fail(`Invalid or out-of-range integer '${text}'`);
  return value;
}

const foldCase = (text: string) => text.replace(/[A-Z]/g, c => c.toLowerCase());

export class NameLookup {
  readonly names: NameTable | null;
  private readonly indexes = new Map<string, number>();
  private indexed = 0;

  constructor(names: NameTable | null) {
    this.names = names;
  }

  findOrAppend(text: string): number {
    const names = this.names!;
    for (; this.indexed < names.length; this.indexed++) {
      const key = foldCase(names[this.indexed]);
      if (!this.indexes.has(key))
        this.indexes.set(key, this.indexed);
    }
    const key = foldCase(text);
    const found = this.indexes.get(key);
    if (found !== undefined)
      return found;
    if (names.length >= UINT32_MAX)
      fail("Name table is full");
    names.push(text);
    this.indexes.set(key, names.length - 1);
    this.indexed = names.length;
    return names.length - 1;
  }
}

function decodeNameRef(node: JsonNode, field: Field, lookup: NameLookup): number {
  const names = lookup.names;
  if (!names)
    fail("Name table required for resolved references");
  const stored = (index: number) => field.type === "i32" ? index | 0 : index;
  if (node.kind === "string")
    return stored(lookup.findOrAppend(node.value));
  object(node, ["index", "value"]);
  const index = uint32(at(node, "index"), "Name index");
  const textNode = at(node, "value");
  const text = withLocation(textNode, () => string(textNode));
  if (index < names.length && names[index] === text)
    return stored(index);
  return stored(withLocation(textNode, () => lookup.findOrAppend(text)));
}

export function decodeField(node: JsonNode, field: Field, lookup: NameLookup): Cell {
  if (field.format === "name-ref" && (node.kind === "object" || node.kind === "string"))
    return decodeNameRef(node, field, lookup);
  switch (field.type) {
    case "string":
    case "utf16":
      return decodeString(node, field);
    case "f32":
    case "f64":
      return decodeFloat(node, field.type);
    case "i64":
      return decodeInt64(node);
    default:
      return decodeInteger(node, field.type);
  }
}
