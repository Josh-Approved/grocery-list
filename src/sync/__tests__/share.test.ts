/**
 * The share link IS the pairing handshake — parse failures must degrade to
 * null (the app shows "not a share link"), never throw into the deep-link
 * handler, and never accept an implausible secret (a truncated link would
 * silently pair onto a dead channel).
 */

import { buildShareLink, canSyncWith, isShareLink, isValidShareSecret, parseShareLink } from '../share';
import { channelId, newSecret, open, seal } from '../crypto';
import { SHARE_SCHEME, SHARE_WEB_URL } from '../shareConfig';

const SECRET = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFE='; // 32 bytes in base64, like every real one

describe('buildShareLink', () => {
  it('builds a web link (tappable in WhatsApp) with the secret in the fragment', () => {
    expect(SHARE_WEB_URL).toBe('https://joshapproved.com/join/grocery-list/');
    const link = buildShareLink('a+b/c=');
    expect(link).toBe(`${SHARE_WEB_URL}#?s=${encodeURIComponent('a+b/c=')}`);
    // The secret must never be in the part a browser sends to the server.
    const url = new URL(link);
    expect(url.search).toBe('');
    expect(`${url.origin}${url.pathname}`).not.toContain(encodeURIComponent('a+b/c='));
  });

  it('falls back to the app-scheme link when the app sets no web base', () => {
    jest.isolateModules(() => {
      jest.doMock('../shareConfig', () => ({ SHARE_SCHEME: 'testapp' }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { buildShareLink: build } = require('../share') as typeof import('../share');
      expect(build('a+b/c=')).toBe(`testapp://join?s=${encodeURIComponent('a+b/c=')}`);
    });
    jest.dontMock('../shareConfig');
  });

  it('still parses on builds that predate web links (their parser read ?s= / &s= only)', () => {
    const oldParser = (url: string) => {
      const m = url.match(/[?&]s=([^&]+)/);
      return m ? decodeURIComponent(m[1]) : null;
    };
    expect(oldParser(buildShareLink(SECRET))).toBe(SECRET);
  });

  it('round-trips: what one phone builds, the other parses back verbatim', () => {
    expect(parseShareLink(buildShareLink(SECRET))).toBe(SECRET);
    // Secrets with URL-hostile characters survive the trip too.
    const hostile = 'abcd/efgh+ijkl/mnop+qrst/uvwx+yz01/2345+67E=';
    expect(parseShareLink(buildShareLink(hostile))).toBe(hostile);
  });
});

describe('parseShareLink', () => {
  it('returns null for a missing url (deep-link APIs deliver null on cold start)', () => {
    expect(parseShareLink(null as unknown as string)).toBeNull();
    expect(parseShareLink(undefined as unknown as string)).toBeNull();
    expect(parseShareLink('')).toBeNull();
  });

  it('returns null for a URL with no secret param — never throws', () => {
    expect(parseShareLink('https://example.com/whatever')).toBeNull();
    expect(parseShareLink(`${SHARE_SCHEME}://join`)).toBeNull();
  });

  it('accepts the secret from any URL carrying s=, first or later param', () => {
    expect(parseShareLink(`https://example.com/join?s=${SECRET}`)).toBe(SECRET);
    expect(parseShareLink(`https://example.com/join?utm=x&s=${SECRET}`)).toBe(SECRET);
  });

  it('accepts the secret from the fragment, with or without the ?', () => {
    expect(parseShareLink(`https://example.com/join/#?s=${SECRET}`)).toBe(SECRET);
    expect(parseShareLink(`https://example.com/join/#s=${SECRET}`)).toBe(SECRET);
  });

  it('keeps accepting old app-scheme links (invites already sent)', () => {
    expect(parseShareLink(`${SHARE_SCHEME}://join?s=${SECRET}`)).toBe(SECRET);
  });

  it('rejects an implausibly short secret (a truncated link must not pair)', () => {
    expect(parseShareLink(`${SHARE_SCHEME}://join?s=short`)).toBeNull();
    expect(parseShareLink(`${SHARE_SCHEME}://join?s=fifteen-chars15`)).toBeNull();
  });

  it('accepts a key of exactly 32 bytes, and nothing shorter or longer', () => {
    const key = (bytes: number) => Buffer.alloc(bytes, 7).toString('base64');
    const link = (s: string) => `${SHARE_SCHEME}://join?s=${encodeURIComponent(s)}`;
    expect(parseShareLink(link(key(32)))).toBe(key(32));
    for (const bytes of [12, 16, 24, 31, 33, 64]) {
      expect(parseShareLink(link(key(bytes)))).toBeNull();
    }
  });

  it.each([
    ['a full stop', '.'],
    ['a closing bracket', ')'],
    ['a bracket and a full stop', ').'],
    ['a comma and more words', ', see you there'],
    ['a space', ' '],
    ['a line break', '\n'],
    ['more text on the next line', '\nSee you there! 100% ready'],
    ['an encoded space', '%20'],
  ])('still finds the whole key when %s comes after it', (_label, after) => {
    for (const s of [SECRET, encodeURIComponent(SECRET)]) {
      expect(parseShareLink(`${SHARE_WEB_URL}#?s=${s}${after}`)).toBe(SECRET);
      expect(parseShareLink(`${SHARE_SCHEME}://join?s=${s}${after}`)).toBe(SECRET);
    }
  });

  it('does not make up a key from one that was cut short', () => {
    for (const cut of [1, 2, 4, 20]) {
      for (const after of ['', '.', ')', ' ', '\n', ' and more words than were cut off']) {
        expect(parseShareLink(`${SHARE_WEB_URL}#?s=${SECRET.slice(0, -cut)}${after}`)).toBeNull();
      }
    }
  });

  it('returns null (not a crash) on malformed percent-encoding', () => {
    expect(parseShareLink(`${SHARE_SCHEME}://join?s=%E0%A4%A`)).toBeNull();
  });
});

describe('isValidShareSecret', () => {
  it('accepts every key this app makes', () => {
    for (let i = 0; i < 200; i++) expect(isValidShareSecret(newSecret())).toBe(true);
  });

  it('accepts one spelling of a key only', () => {
    // The last character before "=" has two spare bits, so E, F, G and H all
    // decode to the same 32 bytes. Only the one we would write is accepted.
    expect(isValidShareSecret(SECRET)).toBe(true);
    for (const last of ['F', 'G', 'H']) {
      expect(isValidShareSecret(SECRET.slice(0, 42) + last + '=')).toBe(false);
    }
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a number', 44],
    ['a list of 44 characters', SECRET.split('')],
    ['44 characters that are not base64', '-'.repeat(44)],
    ['44 characters that decode to 33 bytes', 'A'.repeat(44)],
    ['44 characters that decode to 31 bytes', 'A'.repeat(42) + '=='],
    ['a key with a space after it', SECRET + ' '],
  ])('refuses %s', (_label, value) => {
    expect(isValidShareSecret(value)).toBe(false);
  });
});

describe('canSyncWith', () => {
  const works = (s: string) => {
    try {
      channelId(s);
      return open(s, seal(s, 'Milk')) === 'Milk';
    } catch {
      return false;
    }
  };

  it('is true for exactly the keys two phones can meet on, whatever their length or spelling', () => {
    const lengths = Array.from({ length: 48 }, (_, i) => Buffer.alloc(i + 1, 7).toString('base64'));
    const spelling = SECRET.slice(0, 42) + 'F=';
    const broken = lengths.map((s) => s.slice(0, -1)).filter((s) => s.length % 4 !== 0);
    for (const s of [SECRET, spelling, ...lengths]) expect([s, works(s), canSyncWith(s)]).toEqual([s, true, true]);
    for (const s of [...broken, 'not a key', '-'.repeat(44), SECRET + ' ', SECRET + '.'])
      expect([s, works(s), canSyncWith(s)]).toEqual([s, false, false]);
  });

  it.each([['nothing', undefined], ['null', null], ['empty text', ''], ['a number', 44], ['a record', {}]])(
    'is false for %s',
    (_label, value) => {
      expect(canSyncWith(value)).toBe(false);
    }
  );
});

describe('isShareLink', () => {
  it.each([
    ['a whole web link', buildShareLink(SECRET)],
    ['a web link whose key was cut off', SHARE_WEB_URL!],
    ['a web link without its last slash', SHARE_WEB_URL!.slice(0, -1)],
    ['an app link whose key was cut off', `${SHARE_SCHEME}://join`],
    ['a link with an empty key', `${SHARE_WEB_URL}#?s=`],
    ['any link that carries a key', `https://example.com/x?s=${SECRET}`],
  ])('knows %s was meant as an invite', (_label, url) => {
    expect(isShareLink(url)).toBe(true);
  });

  it.each([
    ['another page', 'https://joshapproved.com/'],
    ['another app link', `${SHARE_SCHEME}://somewhere-else`],
    ['a shorter address', 'https://joshapproved.com/join/'],
    ['nothing', ''],
  ])('leaves %s alone', (_label, url) => {
    expect(isShareLink(url)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// KNOWN-EQUIVALENT MUTANTS (mutation sweep record — do not chase these).
//
// • parseShareLink `if (!m) return null` → false: with no `s=` match, the
//   next line reads `m[1]` off null, which throws INSIDE the try — and the
//   catch returns null, the same answer by the same function. The guard is a
//   readability shortcut over a path the catch already covers, so no input can
//   tell the two apart. ("no secret param" is pinned by the test above, which
//   passes either way.)
// ---------------------------------------------------------------------------
