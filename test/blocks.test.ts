import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, disassemble, parseSchema } from "../src/index.ts";
import { bytes, rejects } from "./support.ts";

test("nonzero record count", () => {
  const schema = parseSchema(`{"blocks":[{"recordCount":{"nonzero":"on"},"fields":[{"name":"id","type":"u8"},{"name":"on","type":"u32"}]}]}`);
  const dat = assemble(`[{"id":1,"on":1},{"id":2,"on":0},{"id":3,"on":5}]`, schema);
  assert.equal(dat[0], 2);
  assert.equal(dat.length, 4 + 15 + 13);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
  assert.equal(schema.blocks[0].nonzero, "on");
  const miscounted = dat.slice();
  miscounted[0] = 3;
  rejects(() => disassemble(miscounted, schema), "nonzero count");
});

test("compact record count", () => {
  const schema = parseSchema(`{"safePackage":false,"blocks":[{"recordCount":"compact","fields":[{"name":"v","type":"u8"}]}]}`);
  const dat = assemble(`[{"v":1},{"v":2}]`, schema);
  assert.deepEqual(dat, bytes(2, 1, 2));
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
  rejects(() => disassemble(bytes(1, 1, 2), schema), "trailing DAT bytes");
  rejects(() => disassemble(bytes(0x40), schema), "Truncated compact index");
  rejects(() => disassemble(bytes(0x81), schema), "Negative compact record count");
});

test("fixed record count", () => {
  const schema = parseSchema(`{"blocks":[{"recordCount":1,"fields":[{"name":"v","type":"u8"}]}]}`);
  const dat = assemble(`[{"v":42}]`, schema);
  assert.equal(dat.length, 14);
  assert.deepEqual([dat[0], dat[1]], [42, 12]);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
  rejects(() => assemble("[]", schema), "record count");
  const badMarker = dat.slice();
  badMarker[1] = 1;
  rejects(() => disassemble(badMarker, schema), "Invalid SafePackage marker");
  const empty = parseSchema(`{"safePackage":false,"blocks":[{"recordCount":0,"fields":[{"name":"a","type":"u8"}]},{"recordCount":"compact","fields":[{"name":"b","type":"u16"}]}]}`);
  assert.deepEqual(assemble(`{"blocks":[[],[{"b":8}]]}`, empty), bytes(1, 8, 0));
  assert.equal(disassemble(bytes(1, 8, 0), empty), `{\n  "blocks": [\n    [],\n    [\n      {\n        "b": 8\n      }\n    ]\n  ]\n}\n`);
  rejects(() => assemble(`{"blocks":[[{"a":1}],[]]}`, empty), "fixed recordCount");
});

test("block layout", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"a","type":"u8"}]},{"recordCount":"eof","fields":[{"name":"b","type":"u8"}]}]}`);
  assert.equal(schema.blocks.length, 2);
  rejects(() => assemble("[]", { clients: [], blocks: [], safePackage: true }), "no blocks");
  const dat = assemble(`{"blocks":[[{"a":1}],[{"b":2},{"b":3}]]}`, schema);
  assert.equal(dat.length, 4 + 1 + 2 + 13);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
  rejects(() => assemble(`{"blocks":[[{"a":1}]]}`, schema), "block count");
  rejects(() => assemble(`{"blocks":[[{"a":1}],[{"wrong":2}]]}`, schema), "Missing JSON property");
  rejects(() => assemble(`{"blocks":[[{"a":1}],[],[]]}`, schema), "block count");
  const counted = parseSchema(`{"safePackage":false,"blocks":[{"recordCount":"compact","fields":[{"name":"id","type":"u8"}]},{"recordCount":{"nonzero":"flag"},"fields":[{"name":"flag","type":"u8"}]}]}`);
  const mixed = assemble(`{"blocks":[[{"id":7}],[{"flag":0},{"flag":1},{"flag":0}]]}`, counted);
  assert.deepEqual(mixed, bytes(1, 7, 1, 0, 0, 0, 0, 1, 0));
  assert.deepEqual(assemble(disassemble(mixed, counted), counted), mixed);
});
