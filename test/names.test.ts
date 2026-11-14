import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, disassemble, parseSchema, readNameTable, writeNameTable } from "../src/index.ts";
import { bytes, rejects, SAFE_PACKAGE } from "./support.ts";

const definition = `{"blocks":[{"fields":[{"name":"name","type":"u32","format":"name-ref"},{"name":"number","type":"u32"}]}]}`;

test("table binary layout and termination", () => {
  const names = ["A\0", "", "A"];
  const table = bytes(3, 0, 0, 0, 4, 0, 0, 0, "A", 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, "A", 0, ...SAFE_PACKAGE);
  assert.deepEqual(writeNameTable(names), table);
  assert.deepEqual(readNameTable(table), names);
  const unicode = ["汉字😀", "a\0b\0"];
  assert.deepEqual(readNameTable(writeNameTable(unicode)), unicode);
  for (let n = 0; n < table.length; n++)
    rejects(() => readNameTable(table.subarray(0, n)));
  const invalid = table.slice();
  invalid[0] = 255;
  rejects(() => readNameTable(invalid), "Name count");
  const trailing = new Uint8Array([...table.subarray(0, table.length - 13), 0, ...SAFE_PACKAGE]);
  rejects(() => readNameTable(trailing), "trailing");
  rejects(() => writeNameTable(["\ud800"]), "surrogate");
});

test("preserve duplicates, unknown indexes and ordinary integers", () => {
  const schema = parseSchema(definition);
  const names = ["Mesh", "Mesh", "Other"];
  const dat = assemble(`[{"name":1,"number":0},{"name":4294967295,"number":1},{"name":99,"number":2}]`, schema);
  const text = disassemble(dat, schema, names);
  for (const expected of [`"index": 1`, `"value": "Mesh"`, `"name": 4294967295`, `"number": 0`])
    assert.ok(text.includes(expected), expected);
  assert.deepEqual(assemble(text, schema, names), dat);
  assert.deepEqual(names, ["Mesh", "Mesh", "Other"]);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
  rejects(() => assemble(text, schema), "Name table required");
});

test("edit, append, reuse and rollback", () => {
  const schema = parseSchema(definition);
  const names = ["Mesh", "Mesh", "Other"];
  const dat = assemble(`[{"name":{"index":1,"value":"Other"},"number":1},{"name":{"index":0,"value":"New"},"number":2},{"name":"New","number":3},{"name":"mesh","number":4}]`, schema, names);
  assert.deepEqual(names, ["Mesh", "Mesh", "Other", "New"]);
  assert.deepEqual(dat, assemble(`[{"name":2,"number":1},{"name":3,"number":2},{"name":3,"number":3},{"name":0,"number":4}]`, schema));
  const before = [...names];
  rejects(() => assemble(`[{"name":"AppendedBeforeError","number":-1}]`, schema, names), "overflow");
  assert.deepEqual(names, before);
  rejects(() => assemble(`[\n  {"name": {"index": 0}, "number": 0}\n]`, schema, names), "name: Missing JSON property: value (line 2, column 12)");
  for (const bad of [`{"index":-1,"value":"x"}`, `{"index":4294967296,"value":"x"}`, `{"index":0}`, `{"index":0,"value":1}`, `{"index":0,"value":"x","extra":1}`]) {
    rejects(() => assemble(`[{"name":${bad},"number":0}]`, schema, names));
    assert.deepEqual(names, before);
  }
});

test("nested arrays and schema validation", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"n","type":"u8"},{"name":"entries","type":"group","count":"n","fields":[{"name":"refs","type":"u32","count":2,"format":"name-ref"}]}]}]}`);
  const names = ["One", "Two"];
  const dat = assemble(`[{"entries":[{"refs":[0,1]},{"refs":[1,0]}]}]`, schema);
  assert.deepEqual(assemble(disassemble(dat, schema, names), schema, names), dat);
  assert.equal(schema.blocks[0].fields[1].members[0].format, "name-ref");
  rejects(() => parseSchema(`{"blocks":[{"fields":[{"name":"x","type":"string","format":"name-ref"}]}]}`), "requires u32");
  rejects(() => parseSchema(`{"blocks":[{"fields":[{"name":"x","type":"u32","format":"other"}]}]}`), "Unknown field format");
  rejects(() => parseSchema(`{"blocks":[{"fields":[{"name":"n","type":"u32","format":"name-ref"},{"name":"values","type":"u8","count":"n"}]}]}`), "cannot be a counter");
});

test("signed reference preserves sentinel", () => {
  const schema = parseSchema(definition);
  schema.blocks[0].fields[0].type = "i32";
  const names = ["Mesh"];
  const dat = assemble(`[{"name":-1,"number":0},{"name":0,"number":1}]`, schema);
  const text = disassemble(dat, schema, names);
  assert.ok(text.includes(`"name": -1`));
  assert.deepEqual(assemble(text, schema, names), dat);
  assert.deepEqual(assemble(`[{"name":"Mesh","number":0}]`, schema, names), assemble(`[{"name":0,"number":0}]`, schema));
});
