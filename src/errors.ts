export interface ErrorDetails {
  detail?: string;
  block?: number;
  record?: number;
  field?: string;
  offset?: number;
  line?: number;
  column?: number;
}

export class L2AsmDisasmError extends Error implements ErrorDetails {
  override readonly name = "L2AsmDisasmError";
  readonly detail: string;
  readonly block?: number;
  readonly record?: number;
  readonly field?: string;
  readonly offset?: number;
  readonly line?: number;
  readonly column?: number;

  constructor(message: string, details: ErrorDetails = {}) {
    super(message);
    this.detail = details.detail ?? message;
    this.block = details.block;
    this.record = details.record;
    this.field = details.field;
    this.offset = details.offset;
    this.line = details.line;
    this.column = details.column;
  }
}

export class LocatedError extends L2AsmDisasmError {
  override readonly offset: number;
  path: string;

  constructor(message: string, offset: number, path = "") {
    super(message);
    this.offset = offset;
    this.path = path;
  }
}

export function fail(message: string, details?: ErrorDetails): never {
  throw new L2AsmDisasmError(message, details);
}
