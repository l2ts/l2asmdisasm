import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { assemble, disassemble, L2AsmDisasmError, parseSchema, parseSchemas } from "../src/index.ts";
import { rejects, roundTrip } from "./support.ts";

test("primitive types", () => {
  roundTrip(parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"a","type":"u32"},{"name":"b","type":"u32"},{"name":"c","type":"i32"},{"name":"d","type":"u16"},{"name":"e","type":"i16"},{"name":"f","type":"u8"},{"name":"g","type":"u8"},{"name":"h","type":"i8"},{"name":"i","type":"f32"},{"name":"j","type":"f64"},{"name":"k","type":"i64"},{"name":"l","type":"compact"},{"name":"m","type":"utf16"},{"name":"n","type":"string"},{"name":"o","type":"string"},{"name":"pad","type":"padding","size":3}]}]}`),
    String.raw`[{"a":4294967295,"b":4294967295,"c":-2147483648,"d":65535,"e":-32768,"f":255,"g":255,"h":-128,"i":-0.0,"j":1e-300,"k":"-9223372036854775808","l":-9000,"m":"A\nB\u0000","n":{"encoding":"byte","value":"é"},"o":{"encoding":"utf16","value":"世界"},"pad":255}]`);
});

test("groups, conditions and parent references", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"flags","type":"u32"},{"name":"n","type":"u32"},{"name":"rows","type":"group","count":"n","fields":[{"name":"id","type":"u32"},{"name":"bytes","type":"u8","count":"n"},{"name":"text","type":"utf16","enabledBy":[[{"field":"id","value":1}]]}]}]}]}`);
  roundTrip(schema, `[{"flags":9,"n":2,"rows":[{"id":1,"bytes":[1,2],"text":"yes"},{"id":0,"bytes":[3,4]}]}]`);
  rejects(() => assemble(`[{"flags":9,"n":1,"rows":[{"id":0,"bytes":[1],"text":"bad"}]}]`, schema), "Disabled field");
  rejects(() => assemble(`[{"flags":9,"n":1,"rows":[]}]`, schema), "Array length");
});

test("nested mesh and material arrays", () => {
  roundTrip(parseSchema(`{"blocks":[{"fields":[{"name":"a","type":"group","fields":[{"name":"meshCount","type":"i32"},{"name":"meshes","type":"utf16","count":"meshCount"},{"name":"textureCount","type":"i32"},{"name":"textures","type":"utf16","count":"textureCount"}]},{"name":"b","type":"group","fields":[{"name":"meshCount","type":"i32"},{"name":"meshes","type":"group","count":"meshCount","fields":[{"name":"name","type":"utf16"},{"name":"byte","type":"u8"},{"name":"value","type":"u32"}]},{"name":"textureCount","type":"i32"},{"name":"textures","type":"utf16","count":"textureCount"}]},{"name":"c","type":"group","fields":[{"name":"meshCount","type":"i32"},{"name":"meshes","type":"group","count":"meshCount","fields":[{"name":"name","type":"utf16"},{"name":"bytes","type":"u8","count":2}]},{"name":"textureCount","type":"i32"},{"name":"textures","type":"utf16","count":"textureCount"},{"name":"extraTexture","type":"utf16"}]},{"name":"d","type":"group","fields":[{"name":"count","type":"i32"},{"name":"entries","type":"group","count":"count","fields":[{"name":"id","type":"i32"},{"name":"count","type":"i32"}]}]},{"name":"e","type":"group","fields":[{"name":"count","type":"i32"},{"name":"extra","type":"i32"},{"name":"entries","type":"group","count":"count","fields":[{"name":"id","type":"i32"},{"name":"count","type":"i32"}]}]}]}]}`),
    `[{"a":{"meshes":["mesh"],"textures":["tex"]},"b":{"meshes":[{"name":"mesh2","byte":2,"value":3}],"textures":["tex2"]},"c":{"meshes":[{"name":"mesh3","bytes":[4,5]}],"textures":["tex3"],"extraTexture":"extra"},"d":{"entries":[{"id":8,"count":9}]},"e":{"extra":10,"entries":[{"id":11,"count":12}]}}]`);
  roundTrip(parseSchema(`{"blocks":[{"fields":[{"name":"n","type":"u32"},{"name":"m","type":"group","count":"n","fields":[{"name":"meshCount","type":"i32"},{"name":"meshes","type":"utf16","count":"meshCount"},{"name":"textureCount","type":"i32"},{"name":"textures","type":"utf16","count":"textureCount"}]},{"name":"a","type":"group","fields":[{"name":"count","type":"i32"},{"name":"extra","type":"i32"},{"name":"entries","type":"group","count":"count","fields":[{"name":"id","type":"i32"},{"name":"count","type":"i32"}]}]}]}]}`),
    `[{"m":[{"meshes":[],"textures":[]}],"a":{"extra":99,"entries":[]}}]`);
});

test("duplicate field names have distinct keys", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"a","type":"u32"},{"name":"a","type":"u32"},{"name":"a","type":"u32"},{"name":"n","type":"u32"},{"name":"n","type":"u32"},{"name":"v","type":"u8","count":"n"}]}]}`);
  const dat = assemble(`[{"a":1,"a#2":2,"a#3":3,"n":1,"n#2":9,"v":[8]}]`, schema);
  const result = disassemble(dat, schema);
  assert.ok(result.includes(`"a#2": 2`));
  assert.deepEqual(assemble(result, schema), dat);
});

test("rejects malformed data and definitions", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"id","type":"u8"}]}]}`);
  for (const data of ["", "{}", "[{}]", `[{"id":256}]`, `[{"id":-1}]`, `[{"id":1.5}]`, `[{"id":true}]`, `[{"id":null}]`, `[{"id":1,"extra":2}]`, `[{"id":1,"id":2}]`])
    rejects(() => assemble(data, schema));
  for (const definition of ["{}", `{"blocks":[]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"u128"}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"u8","count":-1}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"u8","count":"n"},{"name":"n","type":"u8"}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"u8","typo":1}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"string","encoding":"utf8"}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"utf16","encoding":"byte"}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"u32","terminated":true}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"u32","format":"id-list"}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"string","format":"csv"}]}]}`,
    `{"blocks":[{"fields":[{"name":"a","type":"constructor"}]}]}`])
    rejects(() => parseSchema(definition));
  const dat = assemble(`[{"id":1}]`, schema);
  dat[dat.length - 1] ^= 1;
  rejects(() => disassemble(dat, schema), "SafePackage marker");
  rejects(() => disassemble(dat.subarray(0, 3), schema), "Truncated");
  const wide = parseSchema(`{"blocks":[{"fields":[{"name":"a","type":"i64"},{"name":"b","type":"f32"}]}]}`);
  rejects(() => assemble(`[{"a":9007199254740993,"b":1}]`, wide), "decimal string");
  rejects(() => assemble(`[{"a":"0","b":1e100}]`, wide), "overflow");
});

test("all bundled definitions parse", () => {
  const directory = new URL("../definitions/", import.meta.url);
  const files = readdirSync(directory).filter(name => name.endsWith(".json"));
  assert.ok(files.length > 0);
  for (const file of files)
    for (const schema of parseSchemas(readFileSync(new URL(file, directory), "utf8")))
      assert.ok(schema.clients.length > 0, file);
});

test("strict parsing", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"value","type":"utf16"}]}]}`);
  for (const text of [String.raw`[{"value":"a","value":"b"}]`, String.raw`[{"value":"\uD800A"}]`, String.raw`[{"value":"\uDC00"}]`,
    String.raw`[{"value":"\uD800"}]`, `[{"value":"raw\nnewline"}]`, `[{"value":"ok",}]`, `[/* comment */{"value":"ok"}]`,
    `[{"value":12}]`, `[{"value":null}]`, `[{"value":"ok"}] false`])
    rejects(() => assemble(text, schema));
  rejects(() => assemble("[".repeat(300) + "]".repeat(300), schema), "JSON: Exceeded stackLimit");
  rejects(() => parseSchemas("[".repeat(300) + "]".repeat(300)), "JSON: Exceeded stackLimit");
  roundTrip(schema, String.raw`[{"value":"😀\u0000"}]`);
  const floats = parseSchema(`{"blocks":[{"fields":[{"name":"value","type":"f64"}]}]}`);
  for (const number of ["01", "-01", "1.", "1e", "1e+", "NaN", "Infinity", "+1", "1e10000"])
    rejects(() => assemble(`[{"value":${number}}]`, floats));
  rejects(() => parseSchema(`{"safePackage":1,"blocks":[{"fields":[{"name":"a","type":"u8"}]}]}`), "boolean");
});

test("error locations", () => {
  const schema = parseSchema(`{"blocks":[{"fields":[{"name":"rows","type":"group","count":2,"fields":[{"name":"id","type":"u8"}]}]}]}`);
  const invalid = `[\n  {"rows": [\n    {"id": 1},\n    {"id": 256}\n  ]}\n]`;
  rejects(() => assemble(invalid, schema), "record 1: rows[1].id: Integer field overflow");
  rejects(() => assemble(`[{"rows": [{"id": 1}, 2]}]`, schema), "record 1: rows[1]: Expected record object");
  rejects(() => assemble("[1]", schema), "record 1: Expected record object (line 1, column 2)");
  const nested = parseSchema(`{"blocks":[{"fields":[{"name":"rows","type":"group","count":2,"fields":[{"name":"id","type":"u8"},{"name":"text","type":"utf16","enabledBy":[[{"field":"id","value":1}]]}]},{"name":"g","type":"group","fields":[{"name":"id","type":"u8"}]}]}]}`);
  rejects(() => assemble(`[{"rows": [{"id": 1, "text": "a"},\n {"id": 0, "text": "b"}], "g": {"id": 0}}]`, nested), "record 1: rows[1].text: Disabled field must be omitted (line 2, column 20)");
  rejects(() => assemble(`[{"rows": [{"id": 0},\n {"id": 0, "zzz": 1}], "g": {"id": 0}}]`, nested), "record 1: rows[1].zzz: Unknown record field (line 2, column 19)");
  rejects(() => assemble(`[{"rows": [{"id": 0}, {"id": 0}], "g": {"id": 300}}]`, nested), "record 1: g.id: Integer field overflow");
  const counted = parseSchema(`{"blocks":[{"fields":[{"name":"n","type":"u8"},{"name":"a","type":"u8","count":"n"}]}]}`);
  rejects(() => assemble(`[\n  {"a": [0${",0".repeat(299)}]}\n]`, counted), "record 1: n: Integer field overflow (line 2, column 3)");
  rejects(() => assemble(invalid, schema), "line 4, column 12");
  rejects(() => assemble("﻿" + invalid, schema), "line 4, column 12");
  rejects(() => assemble(`[\n  {"rows": [\n    {"id: 1},\n    {"id": 2}\n  ]}\n]`, schema), "Control character in string (line 3, column 6)");
  rejects(() => assemble(`[\n  {"rows": [\n    {"id": 1},\n    {"id": 2}\n  }\n]`, schema), "Missing ',' or ']' in array declaration (line 5, column 3)");
  const number = parseSchema(`{"blocks":[{"fields":[{"name":"value","type":"f32"}]}]}`);
  rejects(() => assemble(`[\n  {"value": 1e100}\n]`, number), "line 2, column 13");
  rejects(() => assemble(`[\n  {"value": +1}\n]`, number), "line 2, column 13");
  rejects(() => assemble(`[\n  {"value": 1,\n   "extra": 2}\n]`, number), "line 3, column 13");
  const text = parseSchema(`{"blocks":[{"fields":[{"name":"value","type":"utf16"}]}]}`);
  for (const escape of ["0x41", "+041", "-041", "ZZZZ", " 041"])
    rejects(() => assemble(`[{"value": "\\u${escape}"}]`, text), "Invalid JSON Unicode escape (line 1, column 14)");
  rejects(() => assemble(`[\n  {}\n]`, number), "line 2, column 3");
  const list = parseSchema(`{"blocks":[{"fields":[{"name":"ids","type":"string","format":"id-list"}]}]}`);
  rejects(() => assemble(`[\n  {"ids": [1,\n    -1]}\n]`, list), "line 3, column 5");
  rejects(() => assemble(`[\n  {"ids": {\n    "value": [1],\n    "encoding": "utf8"}}\n]`, list), "line 4, column 17");
});

function details(run: () => unknown) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof L2AsmDisasmError);
    const { detail, block, record, field, offset, line, column } = error;
    return { detail, block, record, field, offset, line, column };
  }
  assert.fail("expected an error");
}

test("error details", () => {
  const schema = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"rows","type":"group","count":2,"fields":[{"name":"id","type":"u8"}]}]}]}`);
  const invalid = `[\n  {"rows": [\n    {"id": 1},\n    {"id": 256}\n  ]}\n]`;
  assert.deepEqual(details(() => assemble(invalid, schema)), {
    detail: "Integer field overflow", block: 1, record: 1, field: "rows[1].id", offset: invalid.indexOf("256"), line: 4, column: 12,
  });
  assert.deepEqual(details(() => assemble(`[\n  1\n]`, schema)), {
    detail: "Expected record object", block: 1, record: 1, field: undefined, offset: 4, line: 2, column: 3,
  });
  const syntax = details(() => assemble(`[\n  {"rows": [\n    {"id": 1},\n    {"id": 2}\n  }\n]`, schema));
  assert.deepEqual([syntax.block, syntax.record, syntax.line, syntax.column], [undefined, undefined, 5, 3]);
  const truncated = details(() => disassemble(new Uint8Array([2, 0, 0, 0, 1, 2, 3]), schema));
  assert.deepEqual([truncated.block, truncated.record, truncated.offset, truncated.line], [1, 2, 6, undefined]);
});

test("float bits round trip", () => {
  const schema = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"f","type":"f32"},{"name":"d","type":"f64"}]}]}`);
  const f = [0, 0x80000000, 1, 0x007fffff, 0x00800000, 0x3dcccccd, 0x7f7fffff, 0x7f800000, 0xff800000, 0x7fc00001, 0x7f800001];
  const d = [0n, 0x8000000000000000n, 1n, 0x000fffffffffffffn, 0x0010000000000000n, 0x3fb999999999999an,
    0x7fefffffffffffffn, 0x7ff0000000000000n, 0xfff0000000000000n, 0x7ff8000000000001n, 0x7ff0000000000001n];
  const count = 8192;
  const view = new DataView(new ArrayBuffer(4 + count * 12));
  view.setUint32(0, count, true);
  let seed = 42n;
  const random = () => (seed = (seed * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn);
  for (let i = 0; i < count; i++) {
    view.setUint32(4 + i * 12, i < f.length ? f[i] : Number(random() >> 32n), true);
    view.setBigUint64(8 + i * 12, i < d.length ? d[i] : random(), true);
  }
  const dat = new Uint8Array(view.buffer);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
});

test("inferred counters", () => {
  const shared = parseSchema(`{"blocks":[{"fields":[{"name":"n","type":"u8"},{"name":"a","type":"u32","count":"n"},{"name":"b","type":"utf16","count":"n"}]}]}`);
  const dat = assemble(`[{"a":[10,20],"b":["x","y"]}]`, shared);
  assert.equal(dat[4], 2);
  assert.deepEqual(assemble(`[{"n":2,"a":[10,20],"b":["x","y"]}]`, shared), dat);
  assert.deepEqual(assemble(disassemble(dat, shared), shared), dat);
  rejects(() => assemble(`[{"a":[1,2],"b":["x"]}]`, shared), "different lengths");
  rejects(() => assemble(`[{"n":1,"a":[1,2],"b":["x"]}]`, shared), "Array length");
  const conditional = parseSchema(`{"blocks":[{"fields":[{"name":"flag","type":"u8"},{"name":"n","type":"i32"},{"name":"values","type":"u8","count":"n","enabledBy":[[{"field":"flag","value":1}]]}]}]}`);
  roundTrip(conditional, `[{"flag":0,"n":-7},{"flag":1,"values":[1,2]}]`);
  rejects(() => assemble(`[{"flag":0}]`, conditional), "Missing JSON property: n");
});

test("edge cases", () => {
  const counted = parseSchema(`{"blocks":[{"fields":[{"name":"n","type":"u8"},{"name":"arr","type":"u8","count":"n"}]}]}`);
  rejects(() => assemble(`[{"arr":[1,2],"zz":5}]`, counted), "zz: Unknown record field");
  const floats = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"f","type":"f32"},{"name":"d","type":"f64"}]}]}`);
  assert.deepEqual([...assemble(`[{"f":-0,"d":-0}]`, floats)].slice(4), new Array(12).fill(0));
  const tricky = new Uint8Array([1, 0, 0, 0, 0xfd, 0x43, 0xae, 0x15, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.ok(disassemble(tricky, floats).includes(`"f": 7.038530691851209e-26`));
  const text = parseSchema(`{"blocks":[{"fields":[{"name":"value","type":"utf16"}]}]}`);
  rejects(() => assemble(`[{"value":${"[".repeat(255)}1${"]".repeat(255)}}]`, text), "JSON: Exceeded stackLimit");
});
