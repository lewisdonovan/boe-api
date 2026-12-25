import { ValidationError } from './errors.js';

/** A calendar day as `YYYY-MM-DD`, `YYYYMMDD`, or a `Date` (read in UTC). */
export type DateInput = string | Date;

/** Normalise a date to the `YYYYMMDD` form used by the BOE and BORME APIs. */
export function toCompactDate(input: DateInput): string {
  let y: number, m: number, d: number;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) throw new ValidationError('Invalid Date object');
    y = input.getUTCFullYear();
    m = input.getUTCMonth() + 1;
    d = input.getUTCDate();
  } else {
    const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(input.trim());
    if (!match) throw new ValidationError(`Invalid date "${input}". Use YYYY-MM-DD or YYYYMMDD.`);
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new ValidationError(`Date does not exist: ${y}-${m}-${d}`);
  }
  return `${String(y).padStart(4, '0')}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}`;
}

/** `YYYYMMDD` → `YYYY-MM-DD`. Returns the input unchanged if it is not 8 digits. */
export function toIsoDate(compact: string): string {
  return /^\d{8}$/.test(compact) ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6)}` : compact;
}
