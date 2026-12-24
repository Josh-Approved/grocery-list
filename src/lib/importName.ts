/**
 * Names for imported lists and kits. An import never renames what is already
 * here, so when names clash it is the newcomer that gets a suffix.
 *
 * Pure, with no file code, so the stores can use it too.
 */

import { normalizeItemName } from '../data/list';

const SUFFIX = /(?: \(imported(?: \d+)?\))+$/;

/** The name without any "(imported)" a previous import gave it. */
export function originalName(name: string): string {
  return name.replace(SUFFIX, '');
}

/** `name` marked as imported, and different from every name in `taken`
 *  (which holds normalized names): "Tacos (imported)", then
 *  "Tacos (imported 2)". A name that already has the suffix doesn't grow a
 *  second one. */
export function importedName(name: string, taken: ReadonlySet<string>): string {
  const base = originalName(name);
  let candidate = `${base} (imported)`;
  for (let n = 2; taken.has(normalizeItemName(candidate)); n++) {
    candidate = `${base} (imported ${n})`;
  }
  return candidate;
}
