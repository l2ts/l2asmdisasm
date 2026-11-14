# l2asmdisasm

TypeScript port of [open-l2asmdisasm](https://github.com/ritsuwastaken/open-l2asmdisasm): converts decrypted L2 DAT files to JSON and back.
Definitions are bundled; see [`JSON.md`](JSON.md) for the format.

## Usage

```bash
$ npm install l2asmdisasm
```

```typescript
import { assemble, disassemble, parseSchema } from "l2asmdisasm";

const schema = parseSchema(`{
  "blocks": [{"fields": [
    {"name": "id", "type": "u32"},
    {"name": "name", "type": "utf16"}
  ]}]
}`);

const dat = assemble(`[{"id": 1, "name": "Example item"}]`, schema);
const json = disassemble(dat, schema);
```

## API

- `parseSchema(json, clientVersion?): Schema` selects a layout when a definition has several.
- `parseSchemas(json): Schema[]`
- `disassemble(dat, schema, names?): string`
- `assemble(json, schema, names?): Uint8Array` appends edited names to `names`; it is unchanged on failure.
- `readNameTable(dat): string[]` and `writeNameTable(names): Uint8Array` for decrypted `L2GameDataName.dat`.

Bundled definitions are available as `l2asmdisasm/definitions/<name>.json`. Failures throw `L2AsmDisasmError`.

## CLI

```bash
npx l2asmdisasm disassemble -v CT1.5-L2NA-P831 ItemName-e.dat ItemName-e.json
npx l2asmdisasm assemble -v CT1.5-L2NA-P831 ItemName-e.json ItemName-e.rebuilt.dat
```

Options: `-d` definition file or directory (defaults to bundled definitions), `-v` client version,
`-n` DAT name for definition lookup, `-g` decrypted `L2GameDataName.dat`, `-G` updated name table output.
