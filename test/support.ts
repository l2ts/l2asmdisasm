import assert from "node:assert/strict";
import { assemble, disassemble, L2AsmDisasmError, type Schema } from "../src/index.ts";

export const SAFE_PACKAGE = [12, ..."SafePackage"].map(c => typeof c === "number" ? c : c.charCodeAt(0)).concat(0);

export const bytes = (...values: (number | string)[]) =>
  new Uint8Array(values.map(v => typeof v === "string" ? v.charCodeAt(0) : v));

export function rejects(run: () => unknown, expected = ""): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof L2AsmDisasmError, `unexpected error: ${error}`);
    assert.ok(error.message.includes(expected), `message: ${error.message}`);
    return true;
  });
}

export function roundTrip(schema: Schema, text: string): void {
  const dat = assemble(text, schema);
  assert.deepEqual(assemble(disassemble(dat, schema), schema), dat);
}
