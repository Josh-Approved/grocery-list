/**
 * Fields this version doesn't know, on a list or a kit.
 *
 * They belong to a later version, on someone else's phone. This one keeps them
 * and passes them on, so that a phone that hasn't updated doesn't cost the
 * others their data. (Items need nothing extra: they are merged whole.)
 */

/** Most text all unknown fields of one list or kit may take together. They are
 *  sent with every change, so they can't be allowed to grow without end. */
export const MAX_EXTRA_CHARS = 1024;

type Fields = { [key: string]: unknown };

/** Key-sorted JSON: the same text on every phone for the same value. */
function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Fields;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

/** The unknown fields of `record`, in name order, as many as fit the limit. */
export function extraFields(record: object, known: readonly string[]): Fields {
  const kept: [string, unknown][] = [];
  let size = 0;
  for (const [key, value] of Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (value === undefined || known.includes(key)) continue;
    size += key.length + stable(value).length;
    if (size > MAX_EXTRA_CHARS) break;
    kept.push([key, value]);
  }
  return Object.fromEntries(kept);
}

/** Both copies' unknown fields. Where they disagree the later copy wins, and
 *  between copies of the same date the greater text does, so that it makes no
 *  difference which phone is asking. */
export function mergeExtra(
  a: { record: object; clock: number },
  b: { record: object; clock: number },
  known: readonly string[]
): Fields {
  const fa = extraFields(a.record, known);
  const fb = extraFields(b.record, known);
  const has = (o: Fields, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  const merged = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].map((k): [string, unknown] => {
    if (!has(fa, k)) return [k, fb[k]];
    if (!has(fb, k)) return [k, fa[k]];
    if (a.clock !== b.clock) return [k, a.clock > b.clock ? fa[k] : fb[k]];
    return [k, stable(fa[k]) >= stable(fb[k]) ? fa[k] : fb[k]];
  });
  return extraFields(Object.fromEntries(merged), known);
}
