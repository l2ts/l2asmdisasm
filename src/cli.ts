#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { assemble, disassemble, parseSchema, readNameTable, writeNameTable, type NameTable } from "./index.ts";

const USAGE = `Usage:
  l2asmdisasm --help
  l2asmdisasm disassemble [-d <definition>] [-v <version>] [-n <name>] [-g <names.dat>] <decrypted-dat> <output.json>
  l2asmdisasm assemble [-d <definition>] [-v <version>] [-n <name>] [-g <names.dat>] [-G <names-output.dat>] <input.json> <dat-output>

Options:
  -d <path>     JSON binary definition or definitions directory (defaults to bundled definitions)
  -v <version>  Select client version within the definition file
  -n <name>     DAT basename for discovery (defaults to the input filename)
  -g <path>     Decrypted L2GameDataName.dat; for Helios (EP3) and later
  -G <path>     Output for the updated L2GameDataName.dat; assemble only, defaults to -g
`;

const BUNDLED = fileURLToPath(new URL("../definitions", import.meta.url));

class UsageError extends Error {}

function writeFile(file: string, data: string | Uint8Array, beforeCommit = () => {}): void {
  const temporary = `${file}.tmp`;
  try {
    fs.writeFileSync(temporary, data);
    beforeCommit();
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function canonical(file: string): string {
  const resolved = path.resolve(file);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function samePath(a: string, b: string): boolean {
  if (canonical(a) === canonical(b))
    return true;
  const [x, y] = [a, b].map(file => fs.statSync(file, { throwIfNoEntry: false }));
  return !!x && !!y && x.dev === y.dev && x.ino === y.ino;
}

const readText = (file: string) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));

function resolveDefinition(directory: string, name: string): string {
  if (/[/\\]/.test(name))
    throw new Error("Expected a DAT basename without directories");
  name = name.replace(/[A-Z]/g, c => c.toLowerCase()).replace(/\.(dat|json)$/, "");
  const file = path.join(directory, `${name}.json`);
  if (!name || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error(`Unknown DAT filename: ${name}`);
  return file;
}

function convert(command: string, args: string[]): void {
  const assembling = command === "assemble";
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        d: { type: "string" },
        v: { type: "string" },
        n: { type: "string" },
        g: { type: "string" },
        G: { type: "string" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 2)
    throw new UsageError("Expected an input path and an output path");
  const [input, output] = positionals;
  if (values.G && (!assembling || !values.g))
    throw new UsageError("-G requires assemble with -g");
  let definition = values.d ?? BUNDLED;
  if (fs.statSync(definition, { throwIfNoEntry: false })?.isDirectory())
    definition = resolveDefinition(definition, values.n ?? path.basename(input));
  else if (values.n)
    throw new UsageError("-n requires a definitions directory");
  if ([definition, input].some(source => samePath(source, output)))
    throw new Error("Output must differ from input and definition paths");
  if (values.g && samePath(values.g, output))
    throw new Error("DAT output must differ from the input name table");
  if (values.G && [definition, input, output].some(source => samePath(source, values.G!)))
    throw new Error("Name table output must differ from the definition, input, and DAT output");

  const schema = parseSchema(readText(definition), values.v ?? "");
  const names: NameTable | undefined = values.g ? readNameTable(fs.readFileSync(values.g)) : undefined;
  if (!assembling) {
    writeFile(output, disassemble(fs.readFileSync(input), schema, names));
    return;
  }
  const originalCount = names?.length ?? 0;
  const dat = assemble(readText(input), schema, names);
  writeFile(output, dat, () => {
    if (names && (values.G || names.length !== originalCount))
      writeFile(values.G ?? values.g!, writeNameTable(names));
  });
}

function main(): number {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (args.length === 0 && (command === "--help" || command === "-h")) {
      process.stdout.write(USAGE);
      return 0;
    }
    if (command !== "assemble" && command !== "disassemble")
      throw new UsageError("Unknown command");
    convert(command, args);
    return 0;
  } catch (error) {
    const message = error instanceof TypeError && (error as { code?: string }).code === "ERR_ENCODING_INVALID_ENCODED_DATA"
      ? "Invalid UTF-8"
      : (error as Error).message;
    process.stderr.write(`error: ${message}\n${error instanceof UsageError ? `\n${USAGE}` : ""}`);
    return error instanceof UsageError ? 2 : 1;
  }
}

process.exitCode = main();
