/**
 * The note on a list item or a kit item, and when it was written.
 *
 * A note has a date of its own, or changing the number of an item on one phone
 * would undo the note someone wrote on another at the same time. The date goes
 * with the words it was made for (`noteOf`): versions up to 1.0.15 change the
 * words and leave these two fields as they were, and then the note counts from
 * the item's own date.
 */

/** Most text a note may have. One that is longer already is never cut. */
export const MAX_NOTE = 500;

/** The first MAX_NOTE characters, without half of an emoji at the end. */
export function cutNote(note: string): string {
  if (note.length <= MAX_NOTE) return note;
  const half = /[\ud800-\udbff]$/;
  return note.slice(0, MAX_NOTE).replace(half, '');
}

export interface Noted {
  note?: string;
  /** When the note was written, for the words that `noteOf` stands for. */
  noteAt?: number;
  /** Stands for the words `noteAt` belongs to. */
  noteOf?: string;
}

/** What an item's own date is for, next to the note. */
const CONTENT = ['name', 'quantity', 'category'] as const;
type Content = { [f in (typeof CONTENT)[number]]?: unknown };

type NotedRecord = Noted & { updatedAt: number; deletedAt?: number };

/** A short stand-in for a note's words, '' for no note. (FNV-1a, 32 bits.) */
export function noteMark(note: string | undefined): string {
  if (!note) return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < note.length; i++) {
    h = Math.imul(h ^ note.charCodeAt(i), 0x01000193);
  }
  return `${note.length.toString(36)}.${(h >>> 0).toString(36)}`;
}

const isStamped = (r: Noted): boolean => r.noteAt !== undefined && r.noteOf === noteMark(r.note);

/** When the note was written. Never later than the item's own date, since
 *  writing one dates the item too. */
export function noteDate(r: NotedRecord): number {
  return isStamped(r) ? Math.min(r.noteAt!, r.updatedAt) : r.updatedAt;
}

/** Before anything else about an item changes: put down when its note was
 *  written, or the item's new date would make an old note look new. */
export function datedNote<T extends NotedRecord>(r: T): T {
  return isStamped(r) ? r : { ...r, noteAt: noteDate(r), noteOf: noteMark(r.note) };
}

/** The item with this note, written at `at`. */
export function withNote<T extends NotedRecord>(r: T, note: string | undefined, at: number): T {
  return { ...r, note: note || undefined, noteAt: at, noteOf: noteMark(note) };
}

/**
 * Give the copy that won the merge the other one's note, when that was written
 * later. The item is then dated a thousandth of a second on: phones up to
 * 1.0.15 go by that date alone, and would otherwise keep the old note for good.
 *
 * A deleted item is left alone. Dating one on would set two phones answering
 * each other without end.
 */
export function mergeNote<T extends NotedRecord>(win: T, lose: T): T {
  if (win.deletedAt != null) return win;
  if ((win.note ?? '') === (lose.note ?? '')) {
    // Remember that a note was cleared, or one from before that would come back.
    const isCleared = !win.note && win.noteAt === undefined && isStamped(lose);
    if (!isCleared) return win;
    const dated = withNote(win, undefined, noteDate(lose));
    // Two changes of the same instant: the one that won wouldn't win again with
    // this date in it, and phones would go on showing different things.
    const isTie = win.updatedAt === lose.updatedAt && CONTENT.some((f) => (win as Content)[f] !== (lose as Content)[f]);
    return isTie ? { ...dated, updatedAt: win.updatedAt + 1 } : dated;
  }
  // Its date is then that of the deletion, which says nothing about the note.
  if (lose.deletedAt != null && !isStamped(lose)) return win;
  // Neither phone keeps dates for notes: the item's own date decides, as before.
  if (!isStamped(win) && !isStamped(lose)) return win;
  // No note and no date for that: nobody is known to have cleared one.
  const never = (r: T) => !r.note && r.noteAt === undefined;
  if (never(lose) || (!never(win) && noteDate(lose) <= noteDate(win))) return win;
  return { ...withNote(win, lose.note, noteDate(lose)), updatedAt: win.updatedAt + 1 };
}

/**
 * For kits, whose deleted items keep what they were. A deleted item takes a later
 * note over as well, or it would be gone for good once the deletion is undone.
 * The item's date stays: a deletion needs no answer from any phone.
 */
export function mergeKitNote<T extends NotedRecord>(win: T, lose: T): T {
  if (win.deletedAt == null) return mergeNote(win, lose);
  if (!isStamped(lose) || (win.note ?? '') === (lose.note ?? '')) return win;
  // Words without a date came from an older version, and may be the newest.
  const known = isStamped(win) ? noteDate(win) : win.note ? Infinity : 0;
  return noteDate(lose) > known ? withNote(win, lose.note, noteDate(lose)) : win;
}

const LINE = '\n';
const SOURCE = ' \u00b7 ';

/** A kit item's note as it goes on a list: one line that names the kit. */
export function kitLine(note: string | undefined, kitName: string): string | undefined {
  const words = (note ?? '').trim().replace(/\s*\n\s*/g, ' ');
  return words ? `${words}${SOURCE}${kitName}` : undefined;
}

/** `note` with a line added. The same line isn't repeated, and one that no
 *  longer fits is left out: what is there already is never cut. */
export function addLine(note: string | undefined, line: string | undefined): string | undefined {
  if (!line || note?.split(LINE).includes(line)) return note;
  const longer = note ? note + LINE + line : line;
  return longer.length > MAX_NOTE ? note : longer;
}

/** `note` without the lines that came with one of these kits. */
export function withoutKitLines(note: string | undefined, kitNames: string[]): string | undefined {
  if (!note) return undefined;
  const kept = note.split(LINE).filter((l) => !kitNames.some((n) => l.endsWith(SOURCE + n)));
  return kept.join(LINE).trim() || undefined;
}
