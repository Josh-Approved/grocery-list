/**
 * Manual export / import — canon § Backup & restore Layer 3.
 *
 * Export hands a single JSON file to the system share sheet; the user picks
 * where it goes (nothing leaves until they do). The file is built field by
 * field from what a person would recognize as theirs (names, quantities,
 * notes, aisles, check marks). Anything else stays on the phone, including
 * whatever would let someone join a shared list. So: never copy or spread a
 * stored object into the file, and add a new field here only on purpose.
 *
 * Import only ever adds. Everything gets a fresh id, lists are named
 * "… (imported)", and nothing already on the phone is changed. The file is
 * outside data (another person, another version, a text editor), so each field
 * is read by name and checked, and an entry that makes no sense is left out.
 * An imported list is never shared, whatever the file says.
 *
 * Layer 1 (automatic OS backup) needs no code here: the SQLite DB lives in
 * the app's default document storage, which rides iCloud / Android auto-
 * backup. This file is the always-available escape hatch, independent of the
 * shared-list sync.
 */

import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import {
  type GroceryList,
  type GroceryItem,
  clampQty,
  makeItem,
  makeList,
  normalizeItemName,
  visibleItems,
} from '../data/list';
import {
  type Kit,
  type KitItem,
  makeKit,
  makeKitItem,
  visibleKitItems,
  visibleKits,
} from '../data/kit';
import { DEFAULT_CATEGORY_ORDER, type Category } from '../data/categories';
import { logEvent, logWarn } from '../feedback/log';
import { t } from '../i18n';
import { importedName } from './importName';

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

/** 1: lists only. 2: adds `kits`, and holds only the fields below. Versions of
 *  the app that write 1 can open 2; they read `lists` and ignore the rest. */
const EXPORT_VERSION = 2;

interface ExportedItem {
  name: string;
  quantity: number;
  note?: string;
  category: Category;
  checked: boolean;
  /** Keeps crossed-off items in order, and tells this shop's from the last. */
  checkedAt?: number;
  addedAt: number;
}

interface ExportedList {
  name: string;
  categoryOrder: Category[];
  items: ExportedItem[];
}

interface ExportedKit {
  name: string;
  items: { name: string; quantity: number; note?: string; category: Category }[];
}

interface ExportFile {
  app: 'grocery-list';
  version: number;
  exportedAt: number;
  lists: ExportedList[];
  kits: ExportedKit[];
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function exportedList(list: GroceryList): ExportedList {
  return {
    name: list.name,
    categoryOrder: list.categoryOrder,
    items: visibleItems(list).map((it) => ({
      name: it.name,
      quantity: it.quantity,
      note: it.note,
      category: it.category,
      checked: it.checked,
      checkedAt: it.checked ? it.checkedAt : undefined,
      addedAt: it.addedAt,
    })),
  };
}

function exportedKit(kit: Kit): ExportedKit {
  return {
    name: kit.name,
    items: visibleKitItems(kit).map((it) => ({
      name: it.name,
      quantity: it.quantity,
      note: it.note,
      category: it.category,
    })),
  };
}

export async function exportLists(
  lists: GroceryList[],
  kits: Kit[]
): Promise<void> {
  const file: ExportFile = {
    app: 'grocery-list',
    version: EXPORT_VERSION,
    exportedAt: Date.now(),
    lists: lists.map(exportedList),
    kits: visibleKits(kits).map(exportedKit),
  };
  const stamp = new Date().toISOString().slice(0, 10);
  const uri = `${FileSystem.cacheDirectory}grocery-list-${stamp}.json`;
  await FileSystem.writeAsStringAsync(uri, JSON.stringify(file, null, 2));
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, {
      mimeType: 'application/json',
      dialogTitle: t('settings.exportLists'),
      UTI: 'public.json',
    });
  }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

// Limits no real file comes near: a list of 100 items is under 30 KB. A file
// over one of them is refused whole. Names and notes have no limit of their
// own, as in the rest of the app: importing never shortens anyone's text.
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_LISTS = 2_000;
const MAX_KITS = 2_000;
/** Items and aisles, across the whole file. */
const MAX_ENTRIES = 100_000;

export interface ImportFile {
  outcome: 'read' | 'unreadable' | 'cancelled';
  /** Ready to add: fresh ids, never shared, names marked "(imported)". */
  lists: GroceryList[];
  /** Fresh ids, names as in the file; the kits store settles name clashes. */
  kits: Kit[];
  /** Something in the file couldn't be used, down to a single amount, so it
   *  isn't in `lists` or `kits` as the file had it. */
  leftOut: boolean;
}

type Fields = Record<string, unknown>;

const isRecord = (v: unknown): v is Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Called for each thing in the file that can't be used as it stands. A field
 *  that simply isn't there is no damage: older versions had fewer of them. */
type Damaged = () => void;

/** Text fit to show and save: trimmed, whole characters only, no NULs. ''
 *  when the field isn't text. */
function text(v: unknown, damaged: Damaged): string {
  if (typeof v !== 'string') {
    if (v != null) damaged();
    return '';
  }
  return v
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF\u0000]/g, (m) =>
      m.length === 2 ? m : ''
    )
    .trim();
}

/** Any non-blank name is a valid aisle: custom aisles are just names. */
const aisle = (v: unknown, damaged: Damaged): Category => text(v, damaged) || 'Other';

function quantity(v: unknown, damaged: Damaged): number {
  if (v == null) return 1;
  const usable = typeof v === 'number' ? clampQty(v) : 1;
  if (usable !== v) damaged();
  return usable;
}

/** A moment that has already happened, or undefined if the file has no usable
 *  one. */
function pastTime(v: unknown, now: number, damaged: Damaged): number | undefined {
  if (v == null) return undefined;
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.min(v, now);
  damaged();
  return undefined;
}

/** A part of the file that should be a list of things; empty when it isn't. */
function section(v: unknown, damaged: Damaged): unknown[] {
  if (Array.isArray(v)) return v;
  if (v !== undefined) damaged();
  return [];
}

/** Read each live entry of a list in the file. Deleted entries (exports used to
 *  hold them) are skipped; damaged ones are skipped and reported. */
function readEach<T>(
  raw: unknown[],
  read: (r: Fields, damaged: Damaged) => T | null,
  damaged: Damaged
): T[] {
  const out: T[] = [];
  for (const r of raw) {
    if (isRecord(r) && r.deletedAt != null) continue;
    const value = isRecord(r) ? read(r, damaged) : null;
    if (value) out.push(value);
    else damaged();
  }
  return out;
}

function readItem(r: Fields, damaged: Damaged): GroceryItem | null {
  const name = text(r.name, damaged);
  if (!name) return null;
  const item = makeItem(name, 'en', aisle(r.category, damaged));
  item.quantity = quantity(r.quantity, damaged);
  item.note = text(r.note, damaged) || undefined;
  if (r.checked === true) {
    item.checked = true;
    item.checkedAt = pastTime(r.checkedAt, item.addedAt, damaged);
  } else if (r.checked != null && r.checked !== false) {
    damaged();
  }
  item.addedAt = pastTime(r.addedAt, item.addedAt, damaged) ?? item.addedAt;
  return item;
}

function readList(r: Fields, damaged: Damaged): GroceryList | null {
  if (typeof r.name !== 'string' || !Array.isArray(r.items)) return null;
  // Keep the file's aisle order (built-ins + any custom aisles), then append
  // any built-in the file omitted so every standard aisle stays selectable.
  const order = section(r.categoryOrder, damaged)
    .map((x) => text(x, damaged))
    .filter((x) => x !== '');
  const seen = new Set(order.map((x) => x.toLowerCase()));
  return {
    ...makeList(text(r.name, damaged)),
    items: readEach(r.items, readItem, damaged),
    categoryOrder: [
      ...new Set(order),
      ...DEFAULT_CATEGORY_ORDER.filter((d) => !seen.has(d.toLowerCase())),
    ],
  };
}

function readKitItem(r: Fields, damaged: Damaged): KitItem | null {
  const name = text(r.name, damaged);
  if (!name) return null;
  const item = makeKitItem(name, 'en', aisle(r.category, damaged), quantity(r.quantity, damaged));
  item.note = text(r.note, damaged) || undefined;
  return item;
}

function readKit(r: Fields, damaged: Damaged): Kit | null {
  if (typeof r.name !== 'string' || !Array.isArray(r.items)) return null;
  return {
    ...makeKit(text(r.name, damaged)),
    items: readEach(r.items, readKitItem, damaged),
  };
}

function tooLarge(lists: unknown[], kits: unknown[]): boolean {
  if (lists.length > MAX_LISTS || kits.length > MAX_KITS) return true;
  let entries = 0;
  for (const r of [...lists, ...kits]) {
    if (!isRecord(r)) continue;
    if (Array.isArray(r.items)) entries += r.items.length;
    if (Array.isArray(r.categoryOrder)) entries += r.categoryOrder.length;
  }
  return entries > MAX_ENTRIES;
}

/** Read the picked file and parse it. Null when it can't be read; the log gets
 *  the step and the size, never the contents. */
async function readPickedFile(asset: {
  uri: string;
  size?: number;
}): Promise<unknown> {
  let step = 'size';
  let bytes = asset.size ?? 0;
  try {
    const info = await FileSystem.getInfoAsync(asset.uri);
    if (info.exists) bytes = Math.max(bytes, info.size);
    if (bytes > MAX_FILE_BYTES) throw new Error('too large');
    step = 'read';
    const body = await FileSystem.readAsStringAsync(asset.uri);
    step = 'parse';
    // Some text editors put a byte-order mark in front, which isn't JSON.
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    logWarn('backup', 'import file unreadable', { during: step, bytes });
    return null;
  }
}

/** Pick a file and return what it holds, ready to add. `listNames` are the
 *  names already on this phone, so an imported list can be told apart. Never
 *  throws because of what is in the file. */
export async function pickAndParseLists(
  listNames: string[] = []
): Promise<ImportFile> {
  const nothing = { lists: [], kits: [], leftOut: false };
  const res = await DocumentPicker.getDocumentAsync({
    type: 'application/json',
    copyToCacheDirectory: true,
  });
  if (res.canceled || !res.assets?.[0]) return { ...nothing, outcome: 'cancelled' };

  const file = await readPickedFile(res.assets[0]);
  // A file with neither isn't one of ours. (Version 1 has no kits.)
  if (!isRecord(file) || !(Array.isArray(file.lists) || Array.isArray(file.kits))) {
    return { ...nothing, outcome: 'unreadable' };
  }
  let leftOut = false;
  const damaged = () => {
    leftOut = true;
  };
  const rawLists = section(file.lists, damaged);
  const rawKits = section(file.kits, damaged);
  if (tooLarge(rawLists, rawKits)) {
    logWarn('backup', 'import file too large', {
      lists: rawLists.length,
      kits: rawKits.length,
    });
    return { ...nothing, outcome: 'unreadable' };
  }

  const taken = new Set(listNames.map(normalizeItemName));
  const lists = readEach(rawLists, readList, damaged).map((l) => {
    const name = importedName(l.name, taken);
    taken.add(normalizeItemName(name));
    return { ...l, name };
  });
  const kits = readEach(rawKits, readKit, damaged);
  logEvent('backup', 'import file read', {
    lists: lists.length,
    kits: kits.length,
    leftOut,
  });
  return { outcome: 'read', lists, kits, leftOut };
}
