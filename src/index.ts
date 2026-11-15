import { cellInteger, readCell, Reader, writeCell, Writer } from "./binary.ts";
import { fail, L2AsmDisasmError, LocatedError, type ErrorDetails } from "./errors.ts";
import { decodeField, encodeField, NameLookup, type Out } from "./fields.ts";
import { at, atPath, count, failAt, MAX_VALUES, object, parseDocument, parseRecord, type JsonNode } from "./json.ts";
import { RecordPlan, recordPlans } from "./plan.ts";
import { validateSchema } from "./schema.ts";
import type { Block, NameTable, Schema } from "./types.ts";
import { JsonWriter } from "./writer.ts";

export { L2AsmDisasmError, type ErrorDetails } from "./errors.ts";
export { parseSchema, parseSchemas } from "./schema.ts";
export type * from "./types.ts";

const SAFE_PACKAGE = new Uint8Array([12, ...new TextEncoder().encode("SafePackage"), 0]);

function stripMarker(input: Uint8Array): Uint8Array {
  if (input.length < SAFE_PACKAGE.length)
    fail("Truncated SafePackage marker");
  const tail = input.subarray(input.length - SAFE_PACKAGE.length);
  if (!tail.every((byte, i) => byte === SAFE_PACKAGE[i]))
    fail("Invalid SafePackage marker");
  return input.subarray(0, input.length - SAFE_PACKAGE.length);
}

function rowError(error: unknown, prefix: string, details: ErrorDetails, source = ""): never {
  if (!(error instanceof L2AsmDisasmError))
    throw error;
  const field = error instanceof LocatedError && error.path ? error.path : undefined;
  const message = `${prefix}: ${field ? `${field}: ` : ""}${error.message}`;
  const all = { ...details, field, detail: error.message };
  if (!source)
    fail(message, all);
  failAt(source, message, error instanceof LocatedError ? error.offset : details.offset ?? 0, all);
}

const NOWHERE: JsonNode = { kind: "null", start: 0, end: 0 };

class Cells {
  private n = 0;

  reset(): void {
    this.n = 0;
  }

  add(field: number): void {
    this.n += Math.max(field, 1);
    if (this.n > MAX_VALUES)
      fail("Record exceeds 100000 values");
  }
}

class RecordReader {
  private readonly cells = new Cells();
  private readonly reader: Reader;
  private readonly names: NameTable | null;

  constructor(reader: Reader, names: NameTable | null) {
    this.reader = reader;
    this.names = names;
  }

  row(plan: RecordPlan, block: number, index: number): Map<string, Out> {
    const start = this.reader.offset;
    const record = new Map<string, Out>();
    this.cells.reset();
    try {
      this.walk(plan, record);
      if (this.reader.offset === start)
        fail("Record consumes no bytes");
    } catch (error) {
      rowError(error, `Block ${block + 1}, record ${index + 1}, byte ${start}`, { block: block + 1, record: index + 1, offset: start });
    }
    return record;
  }

  private walk(plan: RecordPlan, record: Map<string, Out>): void {
    plan.values = plan.fields.map(() => 0);
    plan.fields.forEach((field, f) => {
      if (!plan.enabled(field))
        return;
      atPath(plan.keys[f], NOWHERE, () => this.field(plan, f, record));
    });
  }

  private field(plan: RecordPlan, f: number, record: Map<string, Out>): void {
    const field = plan.fields[f];
    const n = field.counter ? count(plan.get(field.counter)) : field.count;
    this.cells.add(n);
    if (!field.array) {
      const [value, cell] = this.item(plan, f);
      record.set(plan.keys[f], value);
      plan.values[f] = cell;
      return;
    }
    const values: Out[] = [];
    record.set(plan.keys[f], values);
    for (let i = 0; i < n; i++) {
      const [value, cell] = atPath(i, NOWHERE, () => this.item(plan, f));
      values.push(value);
      if (i === 0)
        plan.values[f] = cell;
    }
  }

  private item(plan: RecordPlan, f: number): [Out, number] {
    const field = plan.fields[f];
    if (field.type === "group") {
      const record = new Map<string, Out>();
      this.walk(plan.groups[f]!, record);
      return [record, 0];
    }
    const cell = readCell(this.reader, field.type, field.size);
    return [encodeField(cell, field, this.names), cellInteger(cell)];
  }
}

class RecordWriter {
  private readonly cells = new Cells();
  readonly output = new Writer();
  readonly lookup: NameLookup;
  private readonly source: string;

  constructor(source: string, names: NameTable | null) {
    this.source = source;
    this.lookup = new NameLookup(names);
  }

  row(plan: RecordPlan, node: JsonNode, block: number, index: number): void {
    const start = this.output.length;
    this.cells.reset();
    try {
      this.walk(plan, parseRecord(this.source, node));
      if (this.output.length === start)
        fail("Record consumes no bytes");
    } catch (error) {
      rowError(error, `Block ${block + 1}, record ${index + 1}`, { block: block + 1, record: index + 1, offset: node.start }, this.source);
    }
  }

  private walk(plan: RecordPlan, record: JsonNode): void {
    if (record.kind !== "object")
      fail("Expected record object");
    plan.values = plan.fields.map(() => 0);
    let present = 0;
    plan.fields.forEach((field, f) => {
      const key = plan.keys[f];
      const found = record.members.get(key);
      if (plan.enabled(field)) {
        if (found)
          present++;
        atPath(key, found ?? record, () => this.field(plan, f, record, found));
      } else if (found)
        throw new LocatedError("Disabled field must be omitted", found.start, key);
    });
    if (record.members.size === present)
      return;
    for (const [key, value] of record.members)
      if (!plan.keys.includes(key))
        throw new LocatedError("Unknown record field", value.start, key);
  }

  private field(plan: RecordPlan, f: number, record: Extract<JsonNode, { kind: "object" }>, found: JsonNode | undefined): void {
    const field = plan.fields[f];
    const key = plan.keys[f];
    const n = field.counter ? count(plan.get(field.counter)) : field.count;
    this.cells.add(n);
    let value = found;
    if (!value) {
      const inferred = plan.inferredCount(f, k => {
        const node = record.members.get(k);
        if (node && node.kind !== "array")
          fail(`Expected array for ${k}`);
        return node?.items.length;
      });
      value = inferred === undefined
        ? at(record, key)
        : { kind: "number", text: String(inferred), integer: true, start: record.start, end: record.start };
    }
    if (!field.array) {
      plan.values[f] = this.item(plan, f, value);
      return;
    }
    if (value.kind !== "array" || value.items.length !== n)
      fail("Array length differs from count");
    value.items.forEach((item, i) => {
      const cell = atPath(i, item, () => this.item(plan, f, item));
      if (i === 0)
        plan.values[f] = cell;
    });
  }

  private item(plan: RecordPlan, f: number, node: JsonNode): number {
    const field = plan.fields[f];
    if (field.type === "group") {
      this.walk(plan.groups[f]!, node);
      return 0;
    }
    const cell = decodeField(node, field, this.lookup);
    writeCell(this.output, field.type, cell, field.size);
    return cellInteger(cell);
  }
}

function readRecordCount(reader: Reader, block: Block): number {
  const mode = block.recordCount;
  if (mode === "stored")
    return reader.uint(4);
  if (mode === "eof")
    return 0;
  if (mode !== "compact")
    return mode;
  const n = reader.compact();
  if (n < 0)
    fail("Negative compact record count");
  return n;
}

export function readNameTable(input: Uint8Array): NameTable {
  if (input.length < 4 + SAFE_PACKAGE.length)
    fail("Truncated name table");
  const reader = new Reader(stripMarker(input));
  const n = reader.uint(4);
  if (n > reader.remaining / 4)
    fail("Name count exceeds available DAT bytes");
  const names: NameTable = [];
  for (let i = 0; i < n; i++)
    names.push((readCell(reader, "utf16", 0) as { text: string }).text);
  if (reader.remaining)
    fail("Unexpected trailing name table bytes");
  return names;
}

export function writeNameTable(names: NameTable): Uint8Array {
  if (names.length > 0xffffffff)
    fail("Too many name table entries");
  const writer = new Writer();
  writer.uint(names.length, 4);
  for (const name of names)
    writeCell(writer, "utf16", { text: name, wide: true }, 0);
  writer.bytes(SAFE_PACKAGE);
  return writer.finish();
}

export function disassemble(input: Uint8Array, schema: Schema, names?: NameTable): string {
  validateSchema(schema);
  const plans = recordPlans(schema.blocks);
  const reader = new Reader(schema.safePackage ? stripMarker(input) : input);
  const records = new RecordReader(reader, names ?? null);
  const writer = new JsonWriter(schema.blocks.length);
  schema.blocks.forEach((block, b) => {
    const open = block.recordCount === "eof" || block.nonzero !== "";
    const stored = readRecordCount(reader, block);
    let flagged = 0;
    writer.beginBlock();
    for (let row = 0; open ? reader.remaining > 0 : row < stored; row++) {
      const record = records.row(plans[b], b, row);
      if (block.nonzero && plans[b].get(block.nonzero) !== 0)
        flagged++;
      writer.record(record, plans[b]);
    }
    if (block.nonzero && flagged !== stored)
      fail("Stored record count differs from nonzero count");
    writer.endBlock();
  });
  if (reader.remaining)
    fail("Unexpected trailing DAT bytes");
  return writer.finish();
}

function writeBlock(writer: RecordWriter, block: Block, plan: RecordPlan, b: number, records: JsonNode): void {
  if (records.kind !== "array")
    fail("Expected array of records");
  const n = records.items.length;
  if (typeof block.recordCount === "number" && n !== block.recordCount)
    fail("JSON record count differs from fixed recordCount");
  const output = writer.output;
  const start = output.length;
  if (block.recordCount === "stored")
    output.uint(n, 4);
  else if (block.recordCount === "compact") {
    if (n > 0x7fffffff)
      fail("Too many compact-counted records");
    output.compact(n);
  }
  let flagged = 0;
  records.items.forEach((record, row) => {
    writer.row(plan, record, b, row);
    if (block.nonzero && plan.get(block.nonzero) !== 0)
      flagged++;
  });
  if (block.nonzero)
    output.setUint32(start, flagged);
}

export function assemble(json: string, schema: Schema, names?: NameTable): Uint8Array {
  const size = names?.length ?? 0;
  try {
    validateSchema(schema);
    const plans = recordPlans(schema.blocks);
    const single = schema.blocks.length === 1;
    const { source, root } = parseDocument(json, single ? 1 : 3);
    const data = single ? [root] : (at(object(root, ["blocks"]), "blocks"));
    const blocks = Array.isArray(data) ? data : data.kind === "array" ? data.items : null;
    if (!blocks || blocks.length !== schema.blocks.length)
      fail("JSON block count differs from schema");
    const writer = new RecordWriter(source, names ?? null);
    schema.blocks.forEach((block, b) => writeBlock(writer, block, plans[b], b, blocks[b]));
    if (schema.safePackage)
      writer.output.bytes(SAFE_PACKAGE);
    return writer.output.finish();
  } catch (error) {
    if (names)
      names.length = size;
    throw error;
  }
}
