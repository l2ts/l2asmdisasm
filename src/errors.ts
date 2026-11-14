export class L2AsmDisasmError extends Error {
  override readonly name = "L2AsmDisasmError";
}

export class LocatedError extends L2AsmDisasmError {
  readonly offset: number;
  path: string;

  constructor(message: string, offset: number, path = "") {
    super(message);
    this.offset = offset;
    this.path = path;
  }
}

export function fail(message: string): never {
  throw new L2AsmDisasmError(message);
}
