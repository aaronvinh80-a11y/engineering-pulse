declare const isoTimestampBrand: unique symbol;

/**
 * A UTC instant in the one format we store and compare: `YYYY-MM-DDTHH:mm:ss.sssZ`
 * (what `Date#toISOString()` produces). SQLite compares timestamps as text, so mixing
 * formats such as GitHub's `...:00Z` with `...:00.000Z` would break range queries.
 */
export type IsoTimestamp = string & { readonly [isoTimestampBrand]: true };

/** Converts a Date or any parseable date string to the canonical stored format. */
export function toIsoTimestamp(value: Date | string): IsoTimestamp {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid timestamp');
  }
  return date.toISOString() as IsoTimestamp;
}
