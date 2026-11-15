import { fail, L2AsmDisasmError, LocatedError, type ErrorDetails } from "./errors.ts";

export const MAX_VALUES = 100000;
const STACK_LIMIT = 256;

interface Span {
  start: number;
  end: number;
}

export type JsonNode = Span & (
  | { kind: "object"; members: Map<string, JsonNode> }
  | { kind: "array"; items: JsonNode[] }
  | { kind: "string"; value: string }
  | { kind: "number"; text: string; integer: boolean }
  | { kind: "boolean"; value: boolean }
  | { kind: "null" }
  | { kind: "deferred" });

export type JsonObject = Extract<JsonNode, { kind: "object" }>;

export const withoutBom = (text: string) => text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

export function failAt(source: string, message: string, offset: number, details: ErrorDetails = {}): never {
  const end = Math.min(Math.max(offset, 0), source.length);
  let line = 1, lineStart = 0;
  for (let i = source.indexOf("\n"); i !== -1 && i < end; i = source.indexOf("\n", i + 1)) {
    line++;
    lineStart = i + 1;
  }
  const column = end - lineStart + 1;
  fail(`${message} (line ${line}, column ${column})`, { detail: message, ...details, offset: end, line, column });
}

const isHex = (text: string) => /^[0-9a-fA-F]{4}$/.test(text);

const QUOTE = 0x22, BACKSLASH = 0x5c, MINUS = 0x2d, PLUS = 0x2b, ZERO = 0x30, DOT = 0x2e;

const digitAt = (text: string, i: number) => {
  const c = text.charCodeAt(i);
  return c >= 0x30 && c <= 0x39;
};

const exponentAt = (text: string, i: number) => (text.charCodeAt(i) | 0x20) === 0x65;

function validateTokens(text: string): void {
  let i = 0;
  const hexUnit = () => {
    if (text.length - i < 4)
      fail("Truncated JSON Unicode escape");
    const digits = text.slice(i, i + 4);
    if (!isHex(digits))
      fail("Invalid JSON Unicode escape");
    i += 4;
    return parseInt(digits, 16);
  };
  try {
    while (i < text.length) {
      const c = text.charCodeAt(i++);
      if (c === QUOTE) {
        while (i < text.length) {
          const ch = text.charCodeAt(i++);
          if (ch === QUOTE)
            break;
          if (ch !== BACKSLASH)
            continue;
          if (i === text.length)
            break;
          if (text.charCodeAt(i++) !== 0x75)
            continue;
          const high = hexUnit();
          if (high >= 0xdc00 && high <= 0xdfff)
            fail("Unpaired JSON Unicode surrogate");
          if (high < 0xd800 || high > 0xdbff)
            continue;
          if (text.charCodeAt(i) !== BACKSLASH || text.charCodeAt(i + 1) !== 0x75)
            fail("Unpaired JSON Unicode surrogate");
          i += 2;
          const low = hexUnit();
          if (low < 0xdc00 || low > 0xdfff)
            fail("Invalid JSON Unicode surrogate pair");
        }
      } else if (c === PLUS)
        fail("Leading plus in JSON number");
      else if (c === MINUS || (c >= 0x30 && c <= 0x39)) {
        i--;
        if (c === MINUS)
          i++;
        if (!digitAt(text, i))
          fail("Invalid JSON number");
        if (text.charCodeAt(i++) === ZERO) {
          if (digitAt(text, i))
            fail("Leading zero in JSON number");
        } else
          while (digitAt(text, i))
            i++;
        if (text.charCodeAt(i) === DOT) {
          i++;
          if (!digitAt(text, i))
            fail("Invalid JSON fraction");
          while (digitAt(text, i))
            i++;
        }
        if (exponentAt(text, i)) {
          i++;
          if (text.charCodeAt(i) === PLUS || text.charCodeAt(i) === MINUS)
            i++;
          if (!digitAt(text, i))
            fail("Invalid JSON exponent");
          while (digitAt(text, i))
            i++;
        }
      }
    }
  } catch (error) {
    if (!(error instanceof L2AsmDisasmError))
      throw error;
    failAt(text, error.message, i ? i - 1 : 0);
  }
}

class Parser {
  private pos: number;
  private depth = 0;
  private readonly text: string;
  private readonly end: number;
  private readonly deferDepth: number;

  constructor(text: string, start: number, end: number, deferDepth: number) {
    this.text = text;
    this.pos = start;
    this.end = end;
    this.deferDepth = deferDepth;
  }

  private error(message: string, offset = this.pos): never {
    throw new LocatedError(`JSON: ${message}`, offset);
  }

  private skipSpace(): void {
    while (this.pos < this.end) {
      const c = this.text.charCodeAt(this.pos);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d)
        break;
      this.pos++;
    }
  }

  document(): JsonNode {
    this.skipSpace();
    const start = this.pos;
    const value = this.value();
    if (value.kind !== "object" && value.kind !== "array" && value.kind !== "deferred")
      this.error("A valid JSON document must be either an array or an object value.", start);
    this.skipSpace();
    if (this.pos < this.end)
      this.error("Extra non-whitespace after JSON value.");
    return value;
  }

  private value(): JsonNode {
    this.skipSpace();
    const start = this.pos;
    const c = this.text.charCodeAt(this.pos);
    if (this.depth >= STACK_LIMIT)
      fail("JSON: Exceeded stackLimit in readValue().");
    if (c === 0x7b || c === 0x5b) {
      if (c === 0x7b && this.depth === this.deferDepth)
        return this.deferred();
      this.depth++;
      const node = c === 0x7b ? this.object() : this.array();
      this.depth--;
      return node;
    }
    if (c === QUOTE)
      return { kind: "string", value: this.string(), start, end: this.pos };
    if (c === MINUS || (c >= 0x30 && c <= 0x39))
      return this.number();
    if (this.literal("true"))
      return { kind: "boolean", value: true, start, end: this.pos };
    if (this.literal("false"))
      return { kind: "boolean", value: false, start, end: this.pos };
    if (this.literal("null"))
      return { kind: "null", start, end: this.pos };
    this.error("Syntax error: value, object or array expected.");
  }

  private literal(word: string): boolean {
    if (this.pos + word.length > this.end || !this.text.startsWith(word, this.pos))
      return false;
    this.pos += word.length;
    return true;
  }

  private deferred(): JsonNode {
    const start = this.pos;
    let level = 0;
    for (; this.pos < this.end; this.pos++) {
      const c = this.text[this.pos];
      if (c === '"') {
        for (this.pos++; this.pos < this.end && this.text[this.pos] !== '"'; this.pos++)
          if (this.text[this.pos] === "\\")
            this.pos++;
      } else if (c === "{" || c === "[")
        level++;
      else if ((c === "}" || c === "]") && --level === 0) {
        this.pos++;
        return { kind: "deferred", start, end: this.pos };
      }
    }
    this.error("Missing '}' or object member name", start);
  }

  private object(): JsonNode {
    const start = this.pos++;
    const members = new Map<string, JsonNode>();
    this.skipSpace();
    if (this.text.charCodeAt(this.pos) === 0x7d) {
      this.pos++;
      return { kind: "object", members, start, end: this.pos };
    }
    for (;;) {
      this.skipSpace();
      if (this.text.charCodeAt(this.pos) !== QUOTE)
        this.error("Missing '}' or object member name");
      const keyStart = this.pos;
      const key = this.string();
      this.skipSpace();
      if (this.text.charCodeAt(this.pos) !== 0x3a)
        this.error("Missing ':' after object member name");
      this.pos++;
      if (members.has(key))
        this.error(`Duplicate key: '${key}'`, keyStart);
      members.set(key, this.value());
      this.skipSpace();
      const c = this.text.charCodeAt(this.pos++);
      if (c === 0x7d)
        return { kind: "object", members, start, end: this.pos };
      if (c !== 0x2c)
        this.error("Missing ',' or '}' in object declaration", this.pos - 1);
    }
  }

  private array(): JsonNode {
    const start = this.pos++;
    const items: JsonNode[] = [];
    this.skipSpace();
    if (this.text.charCodeAt(this.pos) === 0x5d) {
      this.pos++;
      return { kind: "array", items, start, end: this.pos };
    }
    for (;;) {
      items.push(this.value());
      this.skipSpace();
      const c = this.text.charCodeAt(this.pos++);
      if (c === 0x5d)
        return { kind: "array", items, start, end: this.pos };
      if (c !== 0x2c)
        this.error("Missing ',' or ']' in array declaration", this.pos - 1);
    }
  }

  private string(): string {
    const start = this.pos++;
    let result = "";
    let chunk = this.pos;
    while (this.pos < this.end) {
      const c = this.text.charCodeAt(this.pos);
      if (c === 0x22) {
        result += this.text.slice(chunk, this.pos++);
        return result;
      }
      if (c < 0x20)
        this.error("Control character in string", start);
      if (c !== 0x5c) {
        this.pos++;
        continue;
      }
      result += this.text.slice(chunk, this.pos);
      const escape = this.text[this.pos + 1];
      const simple = ESCAPES[escape];
      if (simple !== undefined) {
        result += simple;
        this.pos += 2;
      } else if (escape === "u" && isHex(this.text.slice(this.pos + 2, this.pos + 6))) {
        result += String.fromCharCode(parseInt(this.text.slice(this.pos + 2, this.pos + 6), 16));
        this.pos += 6;
      } else
        this.error("Bad escape sequence in string", start);
      chunk = this.pos;
    }
    this.error("Missing '\"' at end of string", start);
  }

  private number(): JsonNode {
    const start = this.pos;
    const text = this.text;
    if (text.charCodeAt(this.pos) === MINUS)
      this.pos++;
    while (digitAt(text, this.pos))
      this.pos++;
    let integer = true;
    if (text.charCodeAt(this.pos) === DOT) {
      integer = false;
      this.pos++;
      while (digitAt(text, this.pos))
        this.pos++;
    }
    if (exponentAt(text, this.pos)) {
      integer = false;
      this.pos++;
      if (text.charCodeAt(this.pos) === PLUS || text.charCodeAt(this.pos) === MINUS)
        this.pos++;
      while (digitAt(text, this.pos))
        this.pos++;
    }
    return { kind: "number", text: text.slice(start, this.pos), integer, start, end: this.pos };
  }
}

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

function validated(text: string): string {
  if (!text)
    fail("Empty JSON input");
  text = withoutBom(text);
  validateTokens(text);
  return text;
}

function located<T>(text: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (!(error instanceof LocatedError))
      throw error;
    failAt(text, error.message, error.offset);
  }
}

export function parseJson(text: string): JsonNode {
  text = validated(text);
  return located(text, () => new Parser(text, 0, text.length, -1).document());
}

export function parseDocument(text: string, deferDepth: number): { source: string; root: JsonNode } {
  const source = validated(text);
  try {
    return { source, root: new Parser(source, 0, source.length, deferDepth).document() };
  } catch (error) {
    if (!(error instanceof LocatedError))
      throw error;
    return { source, root: parseJson(source) };
  }
}

export function parseRecord(source: string, node: JsonNode): JsonNode {
  return node.kind === "deferred" ? new Parser(source, node.start, node.end, -1).document() : node;
}

export function withLocation<T>(node: JsonNode, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof LocatedError || !(error instanceof L2AsmDisasmError))
      throw error;
    throw new LocatedError(error.message, node.start);
  }
}

export function atPath<T>(segment: string | number, node: JsonNode, run: () => T): T {
  try {
    return withLocation(node, run);
  } catch (error) {
    if (!(error instanceof LocatedError))
      throw error;
    const name = typeof segment === "number" ? `[${segment}]` : segment;
    error.path = !error.path ? name : name + (error.path[0] === "[" ? "" : ".") + error.path;
    throw error;
  }
}

export function at(node: JsonNode, key: string): JsonNode {
  const value = node.kind === "object" ? node.members.get(key) : undefined;
  if (!value)
    fail(`Missing JSON property: ${key}`);
  return value;
}

export function object(node: JsonNode, allowed: readonly string[]): JsonObject {
  if (node.kind !== "object")
    fail("Expected JSON object");
  for (const key of node.members.keys())
    if (!allowed.includes(key))
      fail(`Unknown JSON property: ${key}`);
  return node;
}

export function string(node: JsonNode): string {
  if (node.kind !== "string")
    fail("Expected JSON string");
  return node.value;
}

export function boolean(node: JsonNode): boolean {
  if (node.kind !== "boolean")
    fail("Expected JSON boolean");
  return node.value;
}

const INT64_MIN = -(1n << 63n), INT64_MAX = (1n << 63n) - 1n;

export function bigInteger(node: JsonNode): bigint {
  if (node.kind === "number" && node.integer) {
    const value = BigInt(node.text);
    if (value >= INT64_MIN && value <= INT64_MAX)
      return value;
  }
  fail("Expected signed 64-bit JSON integer");
}

export const integer = (node: JsonNode) =>
  node.kind === "number" && node.integer && node.text.length < 16 ? Number(node.text) : Number(bigInteger(node));

export function count(value: number, minimum = 0): number {
  if (value < minimum || value > MAX_VALUES)
    fail(`Count must be in [${minimum}, 100000]`);
  return value;
}

export const has = (node: JsonObject, key: string) => node.members.has(key);
