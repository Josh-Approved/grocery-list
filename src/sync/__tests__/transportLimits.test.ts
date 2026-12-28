/**
 * How much the drop-box connection reads, and how it counts refusals. What it
 * does with frames of the wrong shape is in hostileInput.test.ts.
 */

jest.mock('@noble/curves/secp256k1.js', () => ({
  schnorr: { getPublicKey: () => new Uint8Array(32).fill(2), sign: () => new Uint8Array(64).fill(3) },
}));
jest.mock('@noble/hashes/sha2.js', () => {
  let n = 0;
  return { sha256: () => new Uint8Array(32).fill((n += 1)) };
});
jest.mock('@noble/hashes/utils.js', () => ({
  bytesToHex: (b: Uint8Array) => Buffer.from(b).toString('hex'),
  utf8ToBytes: (t: string) => Uint8Array.from(Buffer.from(t)),
}));

import { DropBoxTransport, MAX_FRAME_CHARS, STORED_KIND } from '../transport';

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
}

const CHANNEL = 'chan';
const realWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
beforeAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
});
afterAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = realWebSocket;
});

let tr: DropBoxTransport;
const onMessage = jest.fn();
const onPublishResult = jest.fn();
let warn: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  FakeWebSocket.all = [];
  tr = new DropBoxTransport(CHANNEL, onMessage, undefined, undefined, onPublishResult, new Uint8Array(32).fill(3));
  tr.start();
  FakeWebSocket.all.forEach((ws) => ws.onopen?.());
});
afterEach(() => {
  tr.close();
  warn.mockRestore();
  jest.useRealTimers();
});

function frame(id: string, content: string): string {
  const created_at = Math.floor(Date.now() / 1000);
  const ev = { id, pubkey: 'f'.repeat(64), created_at, kind: STORED_KIND, tags: [['t', CHANNEL]], content, sig: '' };
  return JSON.stringify(['EVENT', 'sub', ev]);
}

test('a frame is read up to the limit and no further', () => {
  const room = MAX_FRAME_CHARS - frame('a', '').length;
  const ws = FakeWebSocket.all[0];
  ws.onmessage!({ data: frame('b', 'x'.repeat(room + 1)) });
  expect(onMessage).not.toHaveBeenCalled();
  ws.onmessage!({ data: frame('a', 'x'.repeat(room)) });
  expect(onMessage).toHaveBeenCalledTimes(1);
});

test('the limit is above the most any relay we use carries', () => {
  expect(MAX_FRAME_CHARS).toBeGreaterThan(1_000_000);
});

test('one relay repeating its refusal is not every relay refusing', () => {
  tr.publish('ct');
  const [first, ...rest] = FakeWebSocket.all;
  expect(rest.length).toBeGreaterThan(0);
  const id = JSON.parse(first.sent.at(-1)!)[1].id as string;
  const refuse = (ws: FakeWebSocket) => ws.onmessage!({ data: JSON.stringify(['OK', id, false, 'too big']) });
  for (let i = 0; i < 20; i++) refuse(first);
  expect(onPublishResult).not.toHaveBeenCalled();

  rest.forEach(refuse);
  rest.forEach(refuse);
  expect(onPublishResult.mock.calls).toEqual([[false, 'too big']]);
  expect(warn).toHaveBeenCalledTimes(1);
});

describe('having read what the relays kept', () => {
  const onCaughtUp = jest.fn();
  const done = (ws: FakeWebSocket) => ws.onmessage!({ data: JSON.stringify(['EOSE', JSON.parse(ws.sent[0])[1]]) });
  beforeEach(() => {
    tr.close();
    FakeWebSocket.all = [];
    tr = new DropBoxTransport(CHANNEL, onMessage, undefined, undefined, undefined, new Uint8Array(32).fill(3), onCaughtUp);
    tr.start();
    FakeWebSocket.all.forEach((ws) => ws.onopen?.());
  });

  test('is said once, when the last relay is done', () => {
    const [first, ...rest] = FakeWebSocket.all;
    first.onmessage!({ data: JSON.stringify(['EOSE', 'somebody else']) });
    rest.forEach(done);
    expect(onCaughtUp).not.toHaveBeenCalled();
    done(first);
    done(first);
    jest.advanceTimersByTime(60_000);
    expect(onCaughtUp).toHaveBeenCalledTimes(1);
  });

  test('a relay that is down or silent holds it up for a few seconds only, and without any it is never said', () => {
    jest.advanceTimersByTime(60_000);
    expect(onCaughtUp).not.toHaveBeenCalled();
    done(FakeWebSocket.all[0]);
    jest.advanceTimersByTime(4000);
    expect(onCaughtUp).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2000);
    expect(onCaughtUp).toHaveBeenCalledTimes(1);
  });

  test('counts anew after the phone was offline', () => {
    FakeWebSocket.all.forEach(done);
    expect(onCaughtUp).toHaveBeenCalledTimes(1);
    const before = FakeWebSocket.all;
    FakeWebSocket.all = [];
    before.forEach((ws) => ws.onclose?.());
    jest.advanceTimersByTime(4000);
    FakeWebSocket.all.forEach((ws) => ws.onopen?.());
    expect(onCaughtUp).toHaveBeenCalledTimes(1);
    FakeWebSocket.all.forEach(done);
    expect(onCaughtUp).toHaveBeenCalledTimes(2);
  });
});
