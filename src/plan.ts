import { isInteger } from "./binary.ts";
import { fail } from "./errors.ts";
import type { Block, Field } from "./types.ts";

function fieldKeys(fields: Field[]): string[] {
  const reserved = new Set(fields.map(field => field.name));
  const used = new Set<string>();
  return fields.map(field => {
    let key = field.name;
    for (let suffix = 2; used.has(key); suffix++) {
      key = `${field.name}#${suffix}`;
      while (reserved.has(key))
        key += "#";
    }
    used.add(key);
    return key;
  });
}

export class RecordPlan {
  readonly fields: Field[];
  readonly parent: RecordPlan | null;
  readonly keys: string[];
  readonly index = new Map<string, number>();
  readonly groups: (RecordPlan | null)[];
  readonly counted: number[][];
  readonly notInferable: boolean[];
  values: number[] = [];

  constructor(fields: Field[], parent: RecordPlan | null = null) {
    this.fields = fields;
    this.parent = parent;
    this.keys = fieldKeys(fields);
    this.groups = fields.map(() => null);
    this.counted = fields.map(() => []);
    this.notInferable = fields.map(() => false);
    fields.forEach((field, i) => {
      if (field.counter) {
        const [scope, counter] = this.resolve(field.counter);
        if (scope === this)
          this.counted[counter].push(i);
        else
          scope.notInferable[counter] = true;
      }
      for (const clause of field.enabledBy)
        for (const condition of clause) {
          const [scope, referenced] = this.resolve(condition.field);
          scope.notInferable[referenced] = true;
        }
      if (field.type === "group")
        this.groups[i] = new RecordPlan(field.members, this);
      const existing = this.index.get(field.name);
      if (existing === undefined)
        this.index.set(field.name, i);
      else
        this.notInferable[existing] = this.notInferable[i] = true;
    });
  }

  resolve(name: string): [RecordPlan, number] {
    const found = this.index.get(name);
    if (found !== undefined)
      return [this, found];
    if (this.parent)
      return this.parent.resolve(name);
    fail(`Missing preceding integer field: ${name}`);
  }

  get(name: string): number {
    const [scope, i] = this.resolve(name);
    return scope.values[i];
  }

  enabled(field: Field): boolean {
    return field.enabledBy.length === 0 || field.enabledBy.some(clause =>
      clause.every(c => (BigInt(this.get(c.field)) & c.mask) === c.value));
  }

  inferredCount(i: number, lengthOf: (key: string) => number | undefined): number | undefined {
    const field = this.fields[i];
    if (this.notInferable[i] || this.counted[i].length === 0 || field.array || !isInteger(field.type) || field.enabledBy.length)
      return undefined;
    let length: number | undefined;
    for (const array of this.counted[i]) {
      const n = lengthOf(this.keys[array]);
      if (n === undefined)
        continue;
      if (length !== undefined && length !== n)
        fail(`Arrays sharing counter '${field.name}' have different lengths`);
      length = n;
    }
    return length;
  }
}

export function recordPlans(blocks: Block[]): RecordPlan[] {
  return blocks.map(block => {
    const plan = new RecordPlan(block.fields);
    if (block.nonzero)
      plan.notInferable[plan.index.get(block.nonzero)!] = true;
    return plan;
  });
}
