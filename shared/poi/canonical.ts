/**
 * Canonical JSON for hashing (design sections 8 and 9): one byte sequence per value. Object keys are sorted in
 * byte order of their UTF-8 form (PostgreSQL's `COLLATE "C"`), arrays keep their order, there is no white space,
 * and strings and numbers are written as `JSON.stringify` writes them. A value that JSON cannot carry exactly
 * (`undefined`, a non-finite number) is an error, never a silent `null`.
 */

export type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

const ENCODER = new TextEncoder();

/** Byte order of the UTF-8 forms, which is how PostgreSQL orders text under `COLLATE "C"`. */
export function compareBytes(a: string, b: string): number {
  const left = ENCODER.encode(a);
  const right = ENCODER.encode(b);
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}

export function canonicalJson(value: CanonicalValue): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonicalJson: a number must be finite");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: CanonicalValue) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value !== "object") {
    throw new Error(`canonicalJson: a ${typeof value} has no JSON form`);
  }
  const object = value as { readonly [key: string]: CanonicalValue };
  const members = Object.keys(object)
    .sort(compareBytes)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`);
  return `{${members.join(",")}}`;
}
