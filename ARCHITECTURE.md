# Architecture

A map of the codebase for someone about to change it. For what the app *is* and
how to install it, see the [README](README.md). This is the engineering view:
where things live, how state flows, and the handful of invariants you must not
break.

## What it is, in code terms

A local-first React Native (Expo) app. Every list lives in a SQLite database on
the phone. Two phones can pair once and then shop off one list that stays in sync:
no account, no server we run. Sync is peer-to-peer over public relays, with the
payload end-to-end encrypted, so the relays can't read lists or kits. What they
can see is listed under [What relays can see](#what-relays-can-see).

Stack: React Native + Expo, TypeScript, React Navigation, Zustand for state,
`expo-sqlite` for storage, `@noble/*` + `tweetnacl` for the sync crypto.

## Entry points

- **`App.tsx`**: the root. Hydrates the stores, gates the UI on readiness (so a
  populated database never flashes an empty state), sets up navigation (a
  `Lists | Kits` tab bar inside a stack), starts the sync engine, flushes state
  to disk when the app backgrounds, and handles a tapped share link.
- **`index.ts`**: registers the app. Its first import is the
  `react-native-get-random-values` polyfill so the crypto has a secure RNG.
- **`src/shell/AppShell.tsx`**: shared "chrome" (gesture root, safe area, error
  boundary, themed navigation container, splash). It is synced from a shared
  template; don't fork it per app.

## Directory layout

The `src/` tree is layered, and dependencies point one way only:
`data → store → sync → screens`. Keeping that arrow straight is what lets the
sync logic be unit-tested without a running app.

| dir | role |
|---|---|
| `src/data/` | Pure domain types + pure functions (`makeItem`, `visibleItems`, category logic). No React, no I/O. |
| `src/store/` | Zustand stores (the in-memory source of truth) plus `db.ts`, the SQLite persistence under them. |
| `src/sync/` | The shared-list engine: CRDT merge, the logical clock, encryption, and the relay transport. |
| `src/screens/` | One file per route. Composes stores + components. |
| `src/components/` | Reusable presentational pieces. |
| `src/lib/` | Small pure helpers (ids, links, transfer). |
| `src/theme/`, `src/i18n/` | Design tokens/fonts and translations (6 locales). |

## State & persistence

State lives in **Zustand** stores, one per domain aggregate: `useListsStore`,
`useKitsStore`, `useAccountStore`. The contract, stated in each store's
docblock and worth internalising:

- **Memory is the source of truth; disk is a fire-and-forget backup.** A user
  action calls `set(...)` synchronously (so the UI feels instant), and the
  SQLite write is kicked off without `await`. A failed write warns, it never
  crashes the UI.
- **Every write funnels through one private `mutate(id, fn)` helper** that maps
  the entity, stamps `updatedAt`, and persists. Actions don't hand-roll `set`.
  That's what keeps the timestamp and the save from being forgotten.
- **Deletes are soft.** Removing an item sets a `deletedAt` tombstone instead of
  dropping the row. This is what lets a delete converge across devices instead of
  the item reappearing on the next sync.
- **`flushPending()`** awaits all pending writes; `App.tsx` calls it when the app
  backgrounds so a check made a split-second before switching apps survives an OS
  kill.

Persistence is `src/store/db.ts` (SQLite, one row per list/kit with the items
JSON-encoded in a blob). The database sits in the app's default Documents
location, so it rides the OS's own iCloud / Android backup for free.

## The shared-sync data flow

This is the heart of the app and where a change is most likely to bite. Three
layers, bottom to top:

1. **Transport: `sync/transport.ts`.** A small swarm of free public Nostr
   relays, to several at once; only one needs to deliver. Two kinds of event:
   the "hello" handshake is *ephemeral* (kind 20001 — relays forward it, keep
   nothing); the list state itself is a *deposit* (kind 30078, parameterized
   replaceable — each relay keeps this device's latest sealed copy per list and
   replays it to whoever connects later, so a phone that opens days later gets
   its partner's edits without the partner being online — store-and-forward,
   defect grocery-list-20261018-1). The signing key is derived from the list
   secret plus this device's local list id: stable per device so its deposit is
   replaced rather than piled up, different per device so nobody overwrites a
   partner's slot. It carries no name or account, but it is a stable label for
   one phone on one list. Studio cost: zero.
2. **Encryption: `sync/crypto.ts`.** Everything leaving the device is sealed
   with NaCl secretbox under a key derived from the list's shared secret. Relays
   get ciphertext under a random-looking channel id derived from a *different*
   slice of the same hash. The channel id doesn't give away the key.
3. **Merge: `sync/merge.ts`, `sync/mergeKits.ts`, `sync/mergeRecordSet.ts`.** A
   conflict-free, state-based merge (an LWW-element-set with tombstones). Each
   record wins by timestamp; a delete out-clocks the edit before it. Because the
   merge is commutative, idempotent, and associative, the transport can be
   best-effort: drop a message and it re-converges on the next publish.

Tying them together, **`sync/index.ts`** (the engine) keeps one transport per
shared list, publishes the (encrypted) whole list when it changes locally, and
merges whatever arrives. Kits ride the same channels as a separate control
message: a list's channel carries the kits that live on that list, and no
others. See [Kits and who gets them](#kits-and-who-gets-them).

On (re)connect the engine sends a `hello`; any peer that hears one re-publishes
its full state, which is how a just-opened or just-joined device converges within
seconds instead of waiting for the other side to make an edit.

### Kits and who gets them

A kit lives in one place: one shared list, or just this person
(`store/kitPlaces.ts`). `place` on a kit is the list's local id, or absent for a
just-you kit. It is this phone's own note and is never sent.

- A list's channel carries the kits whose place is that list. A just-you kit is
  never sent. What arrives on a channel is merged into that list's kits only.
- The same kit id on two lists is two kits. The store's actions, the database and
  the screens go by the kit's *key* (`kitKey`: place and id), not its id.
- Moving a kit makes a new one in the new place and deletes the old one there.
  Deleting is for everyone on that list, and leaves other lists' copies alone.
- A deleted kit goes out as its id and dates (`kitsToSend` in `store/kits.ts`).
  Its name and items stay on this phone, for Undo.
- A list that a kit was moved away from hears of it only once the kit is saved in
  its new place.
- When a list leaves the phone, its kits stay as just-you kits, except one that is
  also on another of this person's lists. Its connection stays open, unseen, until
  a relay has its last state (`sync/leaving.ts`). That survives a restart and ends
  after 14 days. Nothing that arrives on it is shown or saved.
- If that last state can only go out later, it is merged first with what the relays
  have from the others (`sync/lastCopy.ts`). An item that isn't in theirs goes out
  only if it is too new for its deletion to have been forgotten. With no copy from
  anyone, no list is sent.

**Phones on 1.0.4 to 1.0.15** have one collection and send all of it on every
channel. They still sync with later versions, and three things follow:

- They pass a list's kits on to their other lists. Later versions can't prevent
  that.
- A deletion on one of their lists deletes the kit on all of them. So before a
  later version deletes a kit from one list, its own copies on other lists go on
  under a new id (`nowId`, worked out from the list's secret and the old id, so
  two phones doing it arrive at the same one).
- `sync/phones.ts` notes which lists were lately used by such a phone.

**Updating** from one of those versions gives each kit its place
(`store/oldKits.ts`): no shared list, just you; one, that list; several, a copy on
each under the same id.

- The new table (`placed_kits`) and columns are made in a step that may fail. On a
  full phone everything shows from the old table, changes wait in memory, and the
  next change or launch tries again. A list shared or joined meanwhile is saved with
  a mark (`noKits`), so that the next launch doesn't put the kits on it.
- Where the kits go is saved before any of them moves, and every try uses that.
  No write is left open across an `await`: each is one statement that can be
  repeated.
- The old table (`kits`) is only read. Every launch compares it with marks of what
  was taken over, so going back to an older version and updating again brings
  along what was made there. It goes after 90 days in which it held nothing new.
- That table doesn't say who deleted a kit, or on which list. So a deletion in it
  counts only for the one shared list there is, and never for a just-you kit.
  Otherwise the kit stays.
- A kit that was deleted or moved here, and that got something new in that table
  since, comes back as a just-you kit.

**The same shared list twice** on one phone becomes one entry at launch
(`store/oneEntry.ts`).

**Known limits**

- A phone restored from a backup made before a kit was moved off a list loses
  that kit: the list says it was deleted there, and the backup doesn't have the
  one it became.
- When two people each delete the same kit from a different list before their
  phones have heard from each other, it can stay on both.
- When somebody changes a kit while it is getting a new id elsewhere, phones that
  know the new id join the two (`followNewIds` in `sync/mergeKits.ts`). A phone on
  1.0.15 in between leaves that id out, and then the list can have the kit twice.
- A note cleared on 1.0.15 can come back if a later version changed the same item
  meanwhile. That phone doesn't say when a note was cleared, and guessing could
  drop a note somebody wrote.
- A 1.0.15 phone on two lists takes a deletion along from one to the other. If that
  kit had just been given a new id, that phone leaves the new id out, and a change
  made to the kit in the same moment can stay behind with the deleted one.
- When a list is deleted, a kit that is also on another list of this person is one
  kit from then on. Somebody who deletes it there deletes it for them too.
- After going back to 1.0.15, a phone sends every kit in its old table to every
  shared list again, also ones that are just-you kits here. After updating again, a
  kit that was deleted there can be back, and what was changed in one there counts
  for each of its copies that still has the same id.
- A list that goes out after it was deleted here can't take into account what
  somebody cleared but hasn't been able to send.
- Deleted kits are kept for good, on the phone and in what is sent.

### Notes

A note has its own date (`data/note.ts`), so a changed number doesn't undo a note
written elsewhere. When a merge takes the losing copy's note, the item is dated a
millisecond on, because versions up to 1.0.15 go by that date alone. The same goes
for an item that was changed there and here in the same instant.

### Joining

A link or a scanned code only leads to a question (`navigation/invites.ts`,
`JoinListScreen`). `joinShared` runs when the person says yes, and not before.

The other side is the same: opening a list's share screen shares nothing.
`shareList` runs on Send link, Copy or Show the code.

### What relays can see

A relay can't open a message, but it does see the phone's internet address, when
it connects, the time and size of each message, the channel id, which slot was
written (list or kits), and the signing key, which is stable per phone per list.
Since 1.0.11 it also keeps the latest sealed copy of each slot. How long it keeps
that copy is up to the relay.

### The clock (why merges don't go haywire)

Comparing two phones' raw wall clocks is unsafe: a phone running a few minutes
fast would win every merge, so a *stale* edit could beat a *fresh* one and a
delete could make a live item vanish. `sync/clock.ts` is a Hybrid Logical Clock
that fixes this: it's monotonic per device, and every time we receive a peer's
data we `observe()` its timestamps so our *next* edit out-clocks them. That turns
"fastest clock wins" into "last action in causal order wins." Stamp every
merge-participating field with `clock.now()`, never `Date.now()`.

## Invariants: don't break these

- **The name has its own clock (`nameUpdatedAt`).** A list's name only changes on
  an explicit rename, never as a side effect of adding an item, and a freshly
  joined device (which has no name of its own, `nameUpdatedAt: 0`) never
  overwrites the creator's name.
- **Merge by shared secret, not by id.** Paired devices have independent local
  list ids; the shared secret is the join key. Keep the local id through a merge.
- **Sharing is permanent.** A list's secret is minted once and never rotates:
  "pair once, synced forever."
- **A kit is sent to its own list and nowhere else.** `kitsToSend` in
  `store/kits.ts` is the only place that decides it.
- **Stamp with the logical clock, not the wall clock.** (See above.)
- **Nothing is added on its own.** Items come from the people on the list, their
  kits, Siri or an imported file.

## Gotchas

- **`store/db.ts` currently keeps its own database connection** and re-declares
  the cross-cutting `app_settings` / `sync_meta` / `tombstones` tables that the
  shared `storage/kv.ts` also owns. They point at the same file; consolidating
  onto one connection is a known cleanup.
- **The sync merge is the trust core. The sync merge and the engine wiring both
  have tests.** If you touch reconnect/backfill/publish
  timing, verify on two real devices, not just with the unit tests.
- **Shell-synced files** (`src/shell/`, most of `src/i18n/` and `src/feedback/`,
  the generic `src/components/*` chrome, `storage/kv.ts`, `lib/backup.ts`) are
  overwrite-synced from a shared template. Edit them upstream, not here, or a
  re-sync will clobber your change.

## Other network traffic

Sync is not the only thing that goes online:

- **QR scanning on Android.** `expo-camera` uses Google's ML Kit. The image is
  processed on the phone, and ML Kit sends Google usage and diagnostic data.
- **Tips and ratings** go through the App Store or Google Play.
- **Updates.** At every start `expo-updates` asks Expo whether there is a newer
  JavaScript bundle for this version of the app (`runtimeVersion` follows the app
  version), so a fix can arrive without a store release.

[PRIVACY.md](PRIVACY.md) says the same in plain words. If you change what the app
sends, change that page in the same commit.

## Exported files

`lib/transfer.ts` writes lists and kits to one unencrypted JSON file, field by
field, with no share secrets. In 1.0.15 and earlier the file includes each shared
list's secret, so whoever has it can join those lists, and it leaves out kits. A
secret never rotates, so a file from those versions keeps working as a key after
the app is updated. Import ignores the secret.

## Siri (iOS)

"Add milk to Grocery List" spoken to Siri adds an item without opening the app.
It's iOS-only (no shippable Android voice equivalent exists in 2026: an
explicit, recorded scope decision). A Swift App Intent in the app target writes
to a shared App Group container; the JS side (`src/siri/`) mirrors the lists in
and drains dictated items into the store on launch. Full design, the platform
rationale, and the Android-deferral plan: [`docs/siri.md`](docs/siri.md).

## Run, test, ship

```
npm install
npm run ios        # or: npm run android, or: npx expo start
npm test           # Jest: the sync trust core lives in src/sync/__tests__
```

The trust core (the CRDT merge, the clock, and a property fuzzer that throws
random skew/offline/restart/loss at 2–3 simulated devices and asserts
convergence) is in `src/sync/__tests__`. `householdSim.test.ts` runs households
of this version and the real 1.0.15 code (`qa/compat/phone-1.0.15`) together.
Afterwards every kit has to be where people left it, with the name, items,
amounts and notes that somebody last gave it (`kitLedger.ts`); `SIM_RUNS=2000`
makes it a long run and prints what it counted. To write a test about a few
phones step by step, use `testPhones.ts`. If you change
anything in `src/sync` or `src/store`, those tests are the first gate. Type-check
with `npx tsc --noEmit`.

Builds are produced with EAS (`eas build`) for both the App Store and Google
Play; both platforms ship in lockstep.
