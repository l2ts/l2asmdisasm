import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, disassemble, parseSchema } from "../src/index.ts";
import { bytes, rejects, roundTrip, SAFE_PACKAGE } from "./support.ts";

const schema = parseSchema(`{"blocks":[{"fields":[
  {"name":"id","type":"u32"},{"name":"name","type":"utf16"},
  {"name":"description","type":"string"},{"name":"flags","type":"u8","count":2}
]}]}`);
const data = String.raw`[{"id":17,"name":"AΩ","description":{"value":"x\u0000\t\\","terminated":false},"flags":[255,0]}]`;
const vector = bytes(1, 0, 0, 0, 17, 0, 0, 0, 4, 0, 0, 0, 0x41, 0, 0xa9, 3, 4, 0x78, 0, 9, 0x5c, 0xff, 0, ...SAFE_PACKAGE);

test("known vector", () => {
  assert.deepEqual(assemble(data, schema), vector);
  assert.deepEqual(assemble(disassemble(vector, schema), schema), vector);
});

test("rejects malformed vector", () => {
  for (let size = 0; size < vector.length; size++)
    rejects(() => disassemble(vector.subarray(0, size), schema));
  rejects(() => disassemble(new Uint8Array([...vector, 0]), schema));
  const malformed = (index: number, value: number) => {
    const copy = vector.slice();
    copy[index] = value;
    return copy;
  };
  rejects(() => disassemble(malformed(0, 0xff), schema));
  rejects(() => disassemble(malformed(8, 0xff), schema), "Truncated");
  const surrogate = malformed(12, 0);
  surrogate[13] = 0xd8;
  rejects(() => disassemble(surrogate, schema), "surrogate");
});

test("strings", () => {
  const strings = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"value","type":"string"}]}]}`);
  const wide = assemble(`[{"value":{"encoding":"utf16","value":"A😀","terminated":false}}]`, strings);
  assert.deepEqual(wide, bytes(1, 0, 0, 0, 0x83, 0x41, 0, 0x3d, 0xd8, 0, 0xde));
  assert.deepEqual(assemble(disassemble(wide, strings), strings), wide);
  roundTrip(strings, `[{"value":""},{"value":{"value":"","terminated":true}},{"value":{"encoding":"utf16","value":"汉字😀"}}]`);
  assert.deepEqual(assemble(`[{"value":""}]`, strings), bytes(1, 0, 0, 0, 0));
  assert.deepEqual(assemble(`[{"value":"A"}]`, strings), bytes(1, 0, 0, 0, 2, "A", 0));
  rejects(() => assemble(`[{"value":{"encoding":"byte","value":"汉"}}]`, strings), "ISO-8859-1");
  rejects(() => assemble(`[{"value":{"encoding":"utf16","value":"","terminated":false}}]`, strings), "Empty UTF-16 string");

  const variants = bytes(8, 0, 0, 0, 0, 1, 0, 1, "A", 2, "A", 0, 3, "A", 0, 0, 0x81, 0, 0, 0x81, "A", 0, 0x82, "A", 0, 0, 0);
  const text = disassemble(variants, strings);
  assert.deepEqual(assemble(text, strings), variants);
  assert.equal(text.indexOf("\\u0000"), text.lastIndexOf("\\u0000"));
  assert.notEqual(text.indexOf("\\u0000"), -1);
  for (const expected of [`"value": "A"`, `"terminated": false`, `"encoding": "utf16"`])
    assert.ok(text.includes(expected), expected);
  for (const value of [`{"value":"A","encoding":"utf8"}`, `{"value":"A","terminated":1}`, `{"value":"A","extra":true}`, `{"encoding":"byte"}`])
    rejects(() => assemble(`[{"value":${value}}]`, strings));

  for (const encoding of ["byte", "utf16"])
    for (const terminated of [false, true]) {
      const layout = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"value","type":"string","encoding":"${encoding}","terminated":${terminated}}]}]}`);
      assert.deepEqual(assemble(disassemble(variants, layout), layout), variants);
      roundTrip(layout, `[{"value":""}]`);
      const ordinary = disassemble(assemble(`[{"value":"Sword"}]`, layout), layout);
      assert.ok(!ordinary.includes("encoding") && !ordinary.includes("terminated") && ordinary.includes(`"Sword"`));
    }

  const unicode = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"value","type":"string","encoding":"utf16"}]}]}`);
  assert.deepEqual(assemble(`[{"value":""}]`, unicode), bytes(1, 0, 0, 0, 0));

  const utf16 = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"value","type":"utf16","terminated":true}]}]}`);
  const terminated = bytes(1, 0, 0, 0, 4, 0, 0, 0, "A", 0, 0, 0);
  assert.deepEqual(assemble(`[{"value":"A"}]`, utf16), terminated);
  assert.deepEqual(assemble(disassemble(terminated, utf16), utf16), terminated);

  const latin1 = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"value","type":"string","terminated":false}]}]}`);
  const high = bytes(1, 0, 0, 0, 4, 0xc9, 0x80, 0x9f, 0xff);
  assert.deepEqual(assemble(disassemble(high, latin1), latin1), high);
  assert.deepEqual(assemble(String.raw`[{"value":"é"}]`, latin1), bytes(1, 0, 0, 0, 1, 0xe9));
  rejects(() => assemble(String.raw`[{"value":"Я"}]`, latin1), "ISO-8859-1");
});

test("id lists", () => {
  for (const type of ["string", "utf16"]) {
    const raw = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"ids","type":"${type}"}]}]}`);
    const list = structuredClone(raw);
    list.blocks[0].fields[0].format = "id-list";
    const dat = assemble(`[{"ids":"1,23,4294967295"},{"ids":""},{"ids":"001,2"},{"ids":"1, 2"},{"ids":"1,2,"},{"ids":"-1,2"},{"ids":"1,,2"}]`, raw);
    const text = disassemble(dat, list);
    assert.deepEqual(assemble(text, list), dat);
    assert.ok(text.includes("[1, 23, 4294967295]"));
    assert.ok(text.includes(`"ids": []`));
    for (const literal of ["001,2", "1, 2", "1,2,", "-1,2", "1,,2"])
      assert.ok(text.includes(literal), literal);
    assert.deepEqual(assemble(`[{"ids":[1,23,4294967295]},{"ids":[]}]`, list), assemble(`[{"ids":"1,23,4294967295"},{"ids":""}]`, raw));
    for (const invalid of ["-1", "4294967296", "1.5", "true", "null", `"1"`])
      rejects(() => assemble(`[{"ids":[${invalid}]}]`, list));
    if (type === "string")
      roundTrip(list, `[{"ids":{"value":[1,2],"encoding":"utf16","terminated":false}}]`);
    list.blocks[0].fields[0].array = true;
    list.blocks[0].fields[0].count = 2;
    roundTrip(list, `[{"ids":[[1,2],[]]}]`);
  }
});

test("integer ranges", () => {
  const numbers = parseSchema(`{"safePackage":false,"blocks":[{"fields":[
    {"name":"a","type":"u32"},{"name":"b","type":"i32"},{"name":"c","type":"u16"},
    {"name":"d","type":"i16"},{"name":"e","type":"u8"},{"name":"f","type":"i8"}]}]}`);
  assert.deepEqual(assemble(`[{"a":4294967295,"b":-2147483648,"c":65535,"d":-32768,"e":255,"f":-128}]`, numbers),
    bytes(1, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 128, 255, 255, 0, 128, 255, 128));
  for (const [type, invalid] of [["u8", "256"], ["u8", "-1"], ["u16", "65536"], ["u32", "4294967296"], ["i8", "-129"], ["i8", "128"],
    ["i16", "-32769"], ["i16", "32768"], ["i32", "-2147483649"], ["i32", "2147483648"], ["compact", "2147483648"], ["padding", "256"]]) {
    const single = parseSchema(`{"blocks":[{"fields":[{"name":"v","type":"${type}"${type === "padding" ? `,"size":2` : ""}}]}]}`);
    rejects(() => assemble(`[{"v":${invalid}}]`, single), "overflow");
  }
});

test("nested array binary layout", () => {
  const layout = parseSchema(`{"blocks":[{"fields":[{"name":"materials","type":"group","fields":[{"name":"count","type":"i32"},{"name":"entries","type":"group","count":"count","fields":[{"name":"id","type":"i32"},{"name":"count","type":"i32"}]}]},{"name":"special","type":"group","fields":[{"name":"count","type":"i32"},{"name":"extra","type":"i32"},{"name":"entries","type":"group","count":"count","fields":[{"name":"id","type":"i32"},{"name":"count","type":"i32"}]}]},{"name":"mesh","type":"group","fields":[{"name":"meshCount","type":"i32"},{"name":"meshes","type":"group","count":"meshCount","fields":[{"name":"name","type":"utf16"},{"name":"bytes","type":"u8","count":2}]},{"name":"textureCount","type":"i32"},{"name":"textures","type":"utf16","count":"textureCount"},{"name":"extraTexture","type":"utf16"}]}]}]}`);
  const dat = bytes(2, 0, 0, 0,
    2, 0, 0, 0, 255, 255, 255, 255, 254, 255, 255, 255, 0x44, 0x33, 0x22, 0x11, 0x88, 0x77, 0x66, 0x55,
    1, 0, 0, 0, 247, 255, 255, 255, 7, 0, 0, 0, 248, 255, 255, 255,
    1, 0, 0, 0, 2, 0, 0, 0, "M", 0, 5, 250, 1, 0, 0, 0, 2, 0, 0, 0, "T", 0, 2, 0, 0, 0, "E", 0,
    0, 0, 0, 0, 0, 0, 0, 0, 246, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...SAFE_PACKAGE);
  assert.deepEqual(assemble(disassemble(dat, layout), layout), dat);
  for (let size = 0; size < dat.length; size++)
    rejects(() => disassemble(dat.subarray(0, size), layout));
  const negative = dat.slice();
  negative.fill(255, 4, 8);
  rejects(() => disassemble(negative, layout), "Count must be");
});

test("conditional fields", () => {
  const conditional = parseSchema(`{"blocks":[{"fields":[{"name":"flags","type":"u32","count":2},{"name":"kind","type":"i32"},{"name":"n","type":"u32"},{"name":"pad","type":"padding","size":3},{"name":"value","type":"u32","enabledBy":[[{"field":"flags","value":2,"mask":2},{"field":"kind","value":3}],[{"field":"kind","value":-1}]]},{"name":"items","type":"utf16","count":"n","enabledBy":[[{"field":"flags","value":1,"mask":1}]]},{"name":"tail","type":"u32"}]}]}`);
  const dat = bytes(4, 0, 0, 0,
    2, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0xa1, 0x86, 1, 0, 170, 170, 170, 77, 0, 0, 0, 9, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 88, 0, 0, 0, 10, 0, 0, 0,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 255, 255, 255, 2, 0, 0, 0, "A", 0, 2, 0, 0, 0, "B", 0, 11, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 12, 0, 0, 0, ...SAFE_PACKAGE);
  assert.deepEqual(assemble(disassemble(dat, conditional), conditional), dat);
  const mixed = dat.slice();
  mixed[21] = 171;
  rejects(() => disassemble(mixed, conditional), "Nonuniform padding");
});

test("conditions preserve signed 64-bit operands", () => {
  const schema = parseSchema(`{"safePackage":false,"blocks":[{"fields":[{"name":"flag","type":"i32"},{"name":"overflow","type":"u8","enabledBy":[[{"field":"flag","value":4294967296}]]},{"name":"masked","type":"u8","enabledBy":[[{"field":"flag","mask":4294967296,"value":0}]]}]}]}`);
  const dat = bytes(2, 0, 0, 0, 0, 0, 0, 0, 42, 255, 255, 255, 255);
  assert.deepEqual(assemble(`[{"flag":0,"masked":42},{"flag":-1}]`, schema), dat);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
  rejects(() => assemble(`[{"flag":0,"overflow":1,"masked":42}]`, schema), "Disabled field must be omitted");
});
