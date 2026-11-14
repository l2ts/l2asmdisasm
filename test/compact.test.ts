import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, disassemble, parseSchema } from "../src/index.ts";
import { bytes, rejects } from "./support.ts";

const single = parseSchema(`{"safePackage":false,"blocks":[{"recordCount":1,"fields":[{"name":"c","type":"compact"}]}]}`);
const followed = parseSchema(`{"safePackage":false,"blocks":[{"recordCount":1,"fields":[{"name":"c","type":"compact"},{"name":"next","type":"u8"}]}]}`);
const many = parseSchema(`{"safePackage":false,"blocks":[{"recordCount":"eof","fields":[{"name":"c","type":"compact"}]}]}`);
const record = (value: number) => `[{"c":${value}}]`;

test("known values", () => {
  const cases: [number, number[]][] = [
    [0, [0x00]], [1, [0x01]], [-1, [0x81]], [63, [0x3f]], [-63, [0xbf]], [64, [0x40, 0x01]], [-64, [0xc0, 0x01]],
    [8191, [0x7f, 0x7f]], [8192, [0x40, 0x80, 0x01]], [1048575, [0x7f, 0xff, 0x7f]], [1048576, [0x40, 0x80, 0x80, 0x01]],
    [134217727, [0x7f, 0xff, 0xff, 0x7f]], [134217728, [0x40, 0x80, 0x80, 0x80, 0x01]],
    [2147483647, [0x7f, 0xff, 0xff, 0xff, 0x0f]], [-2147483648, [0xc0, 0x80, 0x80, 0x80, 0x10]],
  ];
  for (const [value, expected] of cases) {
    const dat = bytes(...expected);
    assert.deepEqual(assemble(record(value), single), dat, String(value));
    assert.deepEqual(assemble(disassemble(dat, single), single), dat);
    assert.ok(disassemble(dat, single).includes(`"c": ${value}`));
  }
});

test("rejects malformed", () => {
  for (const malformed of [[], [0x40], [0x40, 0x80], [0x40, 0x80, 0x80], [0x40, 0x80, 0x80, 0x80], [0x40, 0x80, 0x80, 0x80, 0x10],
    [0xc1, 0x80, 0x80, 0x80, 0x10], [0x40, 0x80, 0x80, 0x80, 0x20], [0x40, 0x80, 0x80, 0x80, 0x80, 0x00]])
    rejects(() => disassemble(bytes(...malformed), single));
  rejects(() => assemble(record(2147483648), single));
});

test("stops at end", () => {
  const text = disassemble(bytes(0x40, 0x01, 0xff), followed);
  assert.ok(text.includes(`"c": 64`) && text.includes(`"next": 255`));
  assert.ok(disassemble(bytes(0xc0, 0x00), single).includes(`"c": 0`));
});

test("random round trip", () => {
  let seed = 0x4c32;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) | 0);
  const json = "[" + Array.from({ length: 20000 }, () => `{"c":${random()}}`).join(",") + "]";
  const dat = assemble(json, many);
  assert.deepEqual(assemble(disassemble(dat, many), many), dat);
});
