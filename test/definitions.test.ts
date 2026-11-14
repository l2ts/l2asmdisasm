import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, parseSchema, parseSchemas } from "../src/index.ts";
import { rejects } from "./support.ts";

const versions = `[
  {"clients":["C3","C4","C6"],"blocks":[{"fields":[{"name":"id","type":"u32"}]}]},
  {"clients":["C5"],"blocks":[{"fields":[{"name":"id","type":"u16"}]}]}
]`;

test("selects layout by client", () => {
  assert.equal(parseSchema(versions, "C4").blocks[0].fields[0].type, "u32");
  assert.equal(parseSchema(versions, "C6").blocks[0].fields[0].type, "u32");
  assert.equal(parseSchema(versions, "C5").blocks[0].fields[0].type, "u16");
  rejects(() => parseSchema(versions, "C7"), "No definition for client version C7; available: C3, C4, C5, C6");
  rejects(() => parseSchema(versions), "Client version required for multiple layouts; available: C3, C4, C5, C6");
  rejects(() => parseSchemas(`[{"clients":["C3","C4"],"blocks":[{"fields":[{"name":"id","type":"u32"}]}]},{"clients":["C4","C5"],"blocks":[{"fields":[{"name":"id","type":"u16"}]}]}]`), "Ambiguous definition");
});

test("versioned layouts", () => {
  assert.equal(parseSchemas(versions).length, 2);
  rejects(() => parseSchemas("[]"), "nonempty");
  rejects(() => parseSchemas(`[{"blocks":[{"fields":[{"name":"id","type":"u32"}]}]}]`), "require clients");
});

test("client metadata does not change binary layout", () => {
  const schema = parseSchema(`{"clients":["C3","C4"],"blocks":[{"fields":[{"name":"id","type":"u32"}]}]}`);
  assert.deepEqual(schema.clients, ["C3", "C4"]);
  assert.deepEqual(assemble(`[{"id":42}]`, schema), assemble(`[{"id":42}]`, { ...schema, clients: [] }));
  assert.equal(parseSchema(`{"blocks":[{"fields":[{"name":"id","type":"u32"}]}]}`, "C9").blocks[0].fields[0].type, "u32");
  rejects(() => parseSchema(`{"clients":["C3"],"blocks":[{"fields":[{"name":"id","type":"u32"}]}]}`, "C9"), "No definition for client version C9; available: C3");
  for (const clients of ["[]", "{}", "[1]", `["C3","C3"]`, `["../C3"]`])
    rejects(() => parseSchema(`{"clients":${clients},"blocks":[{"fields":[{"name":"id","type":"u32"}]}]}`));
});
