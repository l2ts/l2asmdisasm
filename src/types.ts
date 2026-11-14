export type FieldType =
  | "u32" | "i32" | "u16" | "i16" | "u8" | "i8" | "f32" | "f64" | "i64"
  | "compact" | "utf16" | "string" | "padding" | "group";

export type FieldFormat = "plain" | "id-list" | "name-ref";

export interface Condition {
  field: string;
  value: bigint;
  mask: bigint;
}

export interface Field {
  type: FieldType;
  name: string;
  count: number;
  size: number;
  array: boolean;
  counter: string;
  enabledBy: Condition[][];
  members: Field[];
  wide: boolean;
  terminated?: boolean;
  format: FieldFormat;
}

export type RecordCount = "stored" | "compact" | "eof" | number;

export interface Block {
  fields: Field[];
  recordCount: RecordCount;
  nonzero: string;
}

export interface Schema {
  clients: string[];
  blocks: Block[];
  safePackage: boolean;
}

export type NameTable = string[];
