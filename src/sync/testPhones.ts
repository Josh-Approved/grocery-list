/**
 * TEST-ONLY: whole phones that share lists with each other.
 *
 * Each one runs the app's real stores, sync engine and SQL, of this version or
 * of 1.0.15 (qa/compat/phone-1.0.15), on a disk of its own. They share one drop
 * box and one clock, which a phone may read wrongly (`skew`). Every message is
 * really sealed and opened. Nothing here reaches a network.
 *
 * A test file that uses this starts with:
 *
 *   jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
 *   jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
 *   jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
 *   usePhones();
 */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { makeFakeSqlite, type FakeSqlite } from '../store/fakeSqlite';

let t = 1_766_800_000_000;
/** Whose code is running, also after it has waited for something. */
const running = new (require('node:async_hooks').AsyncLocalStorage)();
const active = (): Phone | undefined => running.getStore();
type Timer = { id: number; at: number; phone: Phone | undefined; fn: () => void };
let timers: Timer[] = [];
let nextId = 1;
const opening: { disk: FakeSqlite | null } = { disk: null };

/** For jest.mock('expo-sqlite'), see above. */
export const sqlite = { openDatabaseAsync: async () => opening.disk!.db };

/** Take over the clock for this test file, and keep warnings out of its output. */
export function usePhones(): void {
  let restore: () => void;
  beforeAll(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    restore = installTime();
  });
  afterAll(() => restore());
}

function installTime(): () => void {
  const real = { now: Date.now, set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  Date.now = () => t + (active()?.skew ?? 0);
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const id = nextId++;
    timers.push({ id, at: t + ms, phone: active(), fn });
    return id;
  }) as never;
  globalThis.clearTimeout = ((id: number) => void (timers = timers.filter((x) => x.id !== id))) as never;
  return () => {
    Date.now = real.now;
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
  };
}
const settled = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
};

interface App {
  lists: any;
  kits: any;
  engine: any;
  crypto: any;
  adds?: any;
}
interface Sub { p: Phone; author: string; channel: string; onMessage: any; onReconnect: any; onStatus: any; onCaughtUp?: any }
/** How old a copy a phone still asks for (STORED_WINDOW_S in transport.ts). */
const WINDOW_MS = 21 * 24 * 3600 * 1000;

export class World {
  phones: Phone[] = [];
  box = new Map<string, { channel: string; from: string; ct: string; at: number }>();
  wire: { from: string; channel: string; ct: string }[] = [];
  queue: (() => void)[] = [];
  constructor() {
    timers = [];
  }
  async phone(name: string, o: { old?: boolean; skew?: number; disk?: FakeSqlite } = {}): Promise<Phone> {
    const p = new Phone(this, name, o.old ?? false, o.skew ?? 0, o.disk ?? makeFakeSqlite({ immediate: true }));
    this.phones.push(p);
    await p.open();
    return p;
  }
  /** Let `ms` go by, and everything that is sent in it arrive. */
  async pass(ms = 3000): Promise<void> {
    const until = t + ms;
    let guard = 0;
    for (;;) {
      if (++guard > 200_000) throw new Error('never quiet');
      if (this.queue.length > 0) {
        this.queue.shift()!();
        continue;
      }
      const due = timers.filter((x) => x.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) {
        // What was waiting for the disk may have more to send.
        await settled();
        if (this.queue.length > 0 || timers.some((x) => x.at <= until)) continue;
        break;
      }
      timers = timers.filter((x) => x !== due);
      t = Math.max(t, due.at);
      if (due.phone) due.phone.do(due.fn);
      else due.fn();
    }
    t = until;
  }
  /** Something made by hand by whoever has the link. */
  inject(secret: string, message: unknown, crypto: any, from = 'f'.repeat(64)): void {
    const channel = crypto.channelId(secret);
    const ct = crypto.seal(secret, typeof message === 'string' ? message : JSON.stringify(message));
    for (const p of this.phones) {
      const s = p.subs.get(channel);
      if (s && p.online) this.queue.push(() => p.do(() => s.onMessage(ct, t, from)));
    }
  }
  sent(crypto: any, secret: string, by?: string): any[] {
    const channel = crypto.channelId(secret);
    return this.wire.filter((w) => w.channel === channel && (!by || w.from === by)).map((w) => JSON.parse(crypto.open(secret, w.ct)));
  }
}

export class Phone {
  app!: App;
  online = true;
  subs = new Map<string, Sub>();
  constructor(public w: World, public name: string, public old: boolean, public skew: number, public disk: FakeSqlite) {}
  do<T>(fn: () => T): T {
    return running.run(this, fn);
  }
  /** Start the app's code afresh on this disk. */
  open(): Promise<void> {
    return this.do(() => this.start());
  }
  private async start(): Promise<void> {
    opening.disk = this.disk;
    jest.isolateModules(() => {
      this.app = this.old
        ? {
            lists: require('../../qa/compat/phone-1.0.15/store/lists').useListsStore,
            kits: require('../../qa/compat/phone-1.0.15/store/kits').useKitsStore,
            engine: require('../../qa/compat/phone-1.0.15/sync/index'),
            crypto: require('../../qa/compat/phone-1.0.15/sync/crypto'),
          }
        : {
            lists: require('../store/lists').useListsStore,
            kits: require('../store/kits').useKitsStore,
            engine: require('../sync/index'),
            crypto: require('../sync/crypto'),
            adds: require('../store/kitAdds'),
          };
    });
    // As App.tsx does: all at once.
    await Promise.all([this.L.hydrate(), this.K.hydrate(), this.app.adds?.loadKitAdds()]);
    this.subs.clear();
    this.app.engine.__setTransportFactory((channel: string, onMessage: any, onReconnect: any, onStatus: any, _result: any, seed: Uint8Array, onCaughtUp?: any) => {
      const sub: Sub = { p: this, author: Buffer.from(seed).toString('hex'), channel, onMessage, onReconnect, onStatus, onCaughtUp };
      const send = (ct: string, slot: string | null, onAccepted?: () => void) => {
        if (!this.online || this.subs.get(channel) !== sub) return;
        this.w.wire.push({ from: this.name, channel, ct });
        const at = t;
        if (slot) this.w.box.set(`${channel}|${sub.author}|${slot}`, { channel, from: sub.author, ct, at });
        if (onAccepted) this.w.queue.push(() => this.subs.get(channel) === sub && this.do(onAccepted));
        for (const o of this.w.phones) {
          const s = o !== this && o.online ? o.subs.get(channel) : undefined;
          if (s) this.w.queue.push(() => o.subs.get(channel) === s && o.do(() => s.onMessage(ct, at, sub.author)));
        }
      };
      return {
        start: () => {
          this.subs.set(channel, sub);
          if (this.online) setTimeout(() => this.subs.get(channel) === sub && this.online && this.connect(sub), 20);
        },
        publish: (ct: string) => send(ct, null),
        publishStored: (ct: string, slot: string, onAccepted?: () => void) => send(ct, slot, onAccepted),
        close: () => void (this.subs.get(channel) === sub && this.subs.delete(channel)),
      };
    });
    this.app.engine.startSyncEngine();
    await settled();
  }
  connect(sub: Sub): void {
    this.do(() => {
      sub.onStatus(1);
      sub.onReconnect();
    });
    for (const m of [...this.w.box.values()]) {
      if (m.channel === sub.channel && m.from !== sub.author && m.at > t - WINDOW_MS) this.w.queue.push(() => this.do(() => sub.onMessage(m.ct, m.at, m.from)));
    }
    this.w.queue.push(() => this.online && this.subs.get(sub.channel) === sub && this.do(() => sub.onCaughtUp?.()));
  }
  offline(): void {
    this.online = false;
    for (const s of [...this.subs.values()]) this.do(() => s.onStatus(0));
  }
  back(): void {
    this.online = true;
    for (const s of [...this.subs.values()]) this.connect(s);
  }
  /** Into the background, then gone. `kill`: no warning at all. */
  close(kill = false): Promise<void> {
    return this.do(() => this.stop(kill));
  }
  private async stop(kill: boolean): Promise<void> {
    if (!kill) {
      this.app.engine.flushSyncEngine();
      await Promise.all([this.L.flushPending(), this.K.flushPending()]);
    }
    this.app.engine.stopSyncEngine();
    await settled();
    timers = timers.filter((x) => x.phone !== this);
  }
  async restart(kill = false): Promise<void> {
    await this.close(kill);
    await this.open();
  }
  async update(): Promise<void> {
    await this.close();
    this.old = false;
    await this.open();
  }
  get L(): any {
    return this.app.lists.getState();
  }
  get K(): any {
    return this.app.kits.getState();
  }
  liveKits(): any[] {
    return this.K.kits.filter((k: any) => k.deletedAt == null);
  }
  /** "place name" of every kit there is to see; list names for places. */
  shown(): string[] {
    const name = (id?: string) => this.L.lists.find((l: any) => l.id === id)?.name ?? (id ? 'gone' : 'me');
    return this.liveKits().map((k) => `${this.old ? 'pile' : name(k.place)}: ${k.name}`).sort();
  }
  list(name: string): any {
    return this.L.lists.find((l: any) => l.name === name);
  }
  items(name: string): string[] {
    return this.list(name).items.filter((i: any) => i.deletedAt == null).map((i: any) => `${i.name} x${i.quantity}${i.note ? ` (${i.note})` : ''}${i.checked ? ' done' : ''}`).sort();
  }
  item(list: string, name: string): any {
    return this.list(list).items.find((i: any) => i.name === name && i.deletedAt == null);
  }
  kit(shown: string): any {
    const i = this.liveKits().find((k) => this.shownOf(k) === shown);
    return i;
  }
  shownOf(k: any): string {
    const name = (id?: string) => this.L.lists.find((l: any) => l.id === id)?.name ?? (id ? 'gone' : 'me');
    return `${this.old ? 'pile' : name(k.place)}: ${k.name}`;
  }
  key(k: any): string {
    return this.old ? k.id : k.place ? `${k.place}/${k.id}` : k.id;
  }
}

// --- What people do, in words ---------------------------------------------------

export const share = (p: Phone, name: string): string =>
  p.do(() => p.L.shareList(p.list(name)?.id ?? p.L.createList(name)));
export const join = (p: Phone, secret: string): void => p.do(() => p.L.joinShared(secret));
/** A new kit, on a shared list or (on 1.0.15, always) in the one pile. Returns its key. */
export const kitOn = (p: Phone, name: string, list?: string, items: string[] = ['Salsa']): string =>
  p.do(() => {
    let key = p.K.createKit(name);
    for (const i of items) p.K.addKitItem(key, i, 'en', 'Pantry');
    if (list && !p.old) key = p.K.moveKit(key, p.list(list).id) ?? key;
    return key;
  });
/** The kits to see on a list. */
export const at = (p: Phone, list: string, name?: string): any[] =>
  p.liveKits().filter((k) => (p.old || k.place === p.list(list)?.id) && (!name || k.name === name));
export const takeOff = (p: Phone, list: string, name: string): void =>
  p.do(() => p.K.deleteKit(p.key(at(p, list, name)[0])));
