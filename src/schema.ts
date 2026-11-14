import { isInteger, TYPES } from "./binary.ts";
import { fail } from "./errors.ts";
import { at, bigInteger, boolean, count, has, integer, MAX_VALUES, object, parseJson, string, type JsonNode } from "./json.ts";
import type { Block, Condition, Field, FieldFormat, FieldType, Schema } from "./types.ts";

const MAX_DEPTH = 64;
const UINT32_MAX = 0xffffffff;

function parseFields(values: JsonNode, depth = 0): Field[] {
  if (values.kind !== "array" || values.items.length === 0 || depth > MAX_DEPTH)
    fail("Expected nonempty fields array (maximum depth 64)");
  return values.items.map(node => {
    const v = object(node, ["name", "type", "count", "size", "fields", "enabledBy", "encoding", "terminated", "format"]);
    const name = string(at(v, "name"));
    const type = string(at(v, "type"));
    if (!Object.hasOwn(TYPES, type))
      fail(`Unknown binary type: ${type}`);
    const field: Field = {
      type: type as FieldType, name, count: 1, size: 0, array: false, counter: "",
      enabledBy: [], members: [], wide: false, format: "plain",
    };
    if (has(v, "encoding")) {
      if (field.type !== "string")
        fail("encoding is only valid for string");
      const encoding = string(at(v, "encoding"));
      if (encoding !== "byte" && encoding !== "utf16")
        fail("string encoding must be byte or utf16");
      field.wide = encoding === "utf16";
    }
    if (has(v, "terminated"))
      field.terminated = boolean(at(v, "terminated"));
    if (has(v, "format")) {
      const format = string(at(v, "format"));
      if (format !== "id-list" && format !== "name-ref")
        fail("Unknown field format");
      field.format = format;
    }
    if (has(v, "count")) {
      const n = at(v, "count");
      field.array = true;
      if (n.kind === "string") {
        field.counter = n.value;
        if (!field.counter)
          fail("Empty array counter");
      } else
        field.count = count(integer(n), 1);
    }
    if (field.type === "padding")
      field.size = count(integer(at(v, "size")), 1);
    else if (has(v, "size"))
      fail("size is only valid for padding");
    if (field.type === "group")
      field.members = parseFields(at(v, "fields"), depth + 1);
    else if (has(v, "fields"))
      fail("fields is only valid for group");
    if (has(v, "enabledBy")) {
      const clauses = at(v, "enabledBy");
      if (clauses.kind !== "array" || clauses.items.length === 0)
        fail("enabledBy must be a nonempty array of clauses");
      for (const clause of clauses.items) {
        if (clause.kind !== "array" || clause.items.length === 0)
          fail("Expected nonempty condition clause");
        field.enabledBy.push(clause.items.map((term): Condition => {
          const t = object(term, ["field", "value", "mask"]);
          return {
            field: string(at(t, "field")),
            value: bigInteger(at(t, "value")),
            mask: has(t, "mask") ? bigInteger(at(t, "mask")) : -1n,
          };
        }));
      }
    }
    return field;
  });
}

type Scoped = "other" | "integer" | "name-ref";

const FORMATS: readonly FieldFormat[] = ["plain", "id-list", "name-ref"];

function validateFields(fields: Field[], outer: Map<string, Scoped> = new Map(), depth = 0): void {
  if (depth > MAX_DEPTH)
    fail("Schema nesting exceeds 64 groups");
  if (fields.length === 0)
    fail("Schema has no fields");
  const scope = new Map(outer);
  for (const field of fields)
    scope.delete(field.name);
  const local = new Set<string>();
  for (const field of fields) {
    if (!Object.hasOwn(TYPES, field.type))
      fail("Invalid field type");
    if (field.wide && field.type !== "string")
      fail("encoding is only valid for string");
    if (field.terminated !== undefined && field.type !== "string" && field.type !== "utf16")
      fail("terminated is only valid for string or utf16");
    if (!FORMATS.includes(field.format))
      fail("Unknown field format");
    if (field.format === "id-list" && field.type !== "string" && field.type !== "utf16")
      fail("id-list format requires string or utf16");
    if (field.format === "name-ref" && field.type !== "u32" && field.type !== "i32")
      fail("name-ref format requires u32 or i32");
    if (!field.name || /[\t\r\n]/.test(field.name)
      || !Number.isInteger(field.count) || !Number.isInteger(field.size)
      || field.count === 0 || field.count > MAX_VALUES || field.size < 0 || field.size > MAX_VALUES
      || (field.type === "padding") === (field.size === 0)
      || (field.type === "padding" && field.array)
      || (field.type === "group") === (field.members.length === 0)
      || (!field.array && (field.count !== 1 || field.counter)))
      fail("Invalid schema field");
    const require = (name: string) => {
      const found = scope.get(name);
      if (found === "name-ref")
        fail(`name-ref field cannot be a counter or condition: ${name}`);
      if (found !== "integer")
        fail(`Missing preceding integer field: ${name}`);
    };
    if (field.counter)
      require(field.counter);
    for (const clause of field.enabledBy)
      for (const term of clause)
        require(term.field);
    if (field.type === "group")
      validateFields(field.members, scope, depth + 1);
    if (local.has(field.name))
      continue;
    local.add(field.name);
    scope.set(field.name, field.format === "name-ref" ? "name-ref" : isInteger(field.type) ? "integer" : "other");
  }
}

export function validateSchema(schema: Schema): void {
  if (schema.blocks.length === 0)
    fail("Schema has no blocks");
  schema.blocks.forEach((block, i) => {
    const n = block.recordCount;
    if (typeof n === "number" ? !Number.isInteger(n) || n < 0 || n > UINT32_MAX : n !== "stored" && n !== "compact" && n !== "eof")
      fail("Invalid record count");
    validateFields(block.fields);
    if (block.nonzero) {
      const field = block.fields.find(f => f.name === block.nonzero);
      if (n !== "stored" || !field || !isInteger(field.type))
        fail("Record counter must name an integer field");
    }
    if (i + 1 < schema.blocks.length && (n === "eof" || block.nonzero))
      fail("Only the last block may run to the end");
  });
}

const validClientName = (name: string) => name !== "." && name !== ".." && /^[A-Za-z0-9._-]+$/.test(name);

function schemaValue(node: JsonNode): Schema {
  const root = object(node, ["blocks", "safePackage", "clients"]);
  const schema: Schema = { clients: [], blocks: [], safePackage: true };
  if (has(root, "clients")) {
    const clients = at(root, "clients");
    if (clients.kind !== "array" || clients.items.length === 0)
      fail("Expected nonempty clients array");
    for (const client of clients.items) {
      const name = string(client);
      if (!validClientName(name) || schema.clients.includes(name))
        fail(`Invalid or duplicate client version: ${name}`);
      schema.clients.push(name);
    }
  }
  if (has(root, "safePackage"))
    schema.safePackage = boolean(at(root, "safePackage"));
  const definitions = at(root, "blocks");
  if (definitions.kind !== "array" || definitions.items.length === 0)
    fail("Expected nonempty blocks array");
  for (const node of definitions.items) {
    const v = object(node, ["fields", "recordCount"]);
    const block: Block = { fields: parseFields(at(v, "fields")), recordCount: "stored", nonzero: "" };
    if (has(v, "recordCount")) {
      const n = at(v, "recordCount");
      if (n.kind === "string") {
        if (n.value !== "compact" && n.value !== "eof")
          fail(`Unknown recordCount mode: ${n.value}`);
        block.recordCount = n.value;
      } else if (n.kind === "object") {
        block.nonzero = string(at(object(n, ["nonzero"]), "nonzero"));
        if (!block.nonzero)
          fail("Empty nonzero field");
      } else {
        block.recordCount = integer(n);
        if (block.recordCount < 0)
          fail("Fixed recordCount must be nonnegative");
      }
    }
    schema.blocks.push(block);
  }
  validateSchema(schema);
  return schema;
}

export function parseSchemas(text: string): Schema[] {
  const root = parseJson(text);
  if (root.kind !== "array")
    return [schemaValue(root)];
  if (root.items.length === 0)
    fail("Expected nonempty schema array");
  const clients = new Set<string>();
  return root.items.map(node => {
    const schema = schemaValue(node);
    if (schema.clients.length === 0)
      fail("Versioned layouts require clients");
    for (const client of schema.clients) {
      if (clients.has(client))
        fail(`Ambiguous definition for client version ${client}`);
      clients.add(client);
    }
    return schema;
  });
}

export function parseSchema(text: string, clientVersion = ""): Schema {
  const schemas = parseSchemas(text);
  if (schemas.length === 1 && (!clientVersion || schemas[0].clients.length === 0))
    return schemas[0];
  const match = schemas.find(schema => schema.clients.includes(clientVersion));
  if (match)
    return match;
  const available = [...new Set(schemas.flatMap(schema => schema.clients))].sort().join(", ");
  if (!clientVersion)
    fail(`Client version required for multiple layouts; available: ${available}`);
  fail(`No definition for client version ${clientVersion}; available: ${available}`);
}
