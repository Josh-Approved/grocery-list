/**
 * Every string the code asks for exists. `t` returns the key itself when it
 * finds nothing, so a mistyped one shows people "home.deleteList" as text.
 */

import * as fs from 'fs';
import * as path from 'path';
import { t } from '..';

const SRC = path.join(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(file);
    return /\.tsx?$/.test(e.name) ? [file] : [];
  });
}

/** The keys inside each `t(...)`: a plain one, or both sides of a `? :`. */
function keysIn(code: string): string[] {
  const calls = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/\bt\(\s*(?:[^'"()]*\?\s*)?'(\w+(?:\.\w+)+)'(?:\s*:\s*'(\w+(?:\.\w+)+)')?/g);
  return [...calls].flatMap((m) => [m[1], m[2]]).filter((k) => k !== undefined);
}

it('has text for every key used in the app', () => {
  const files = [...sourceFiles(SRC), path.join(SRC, '..', 'App.tsx')];
  const used = files.flatMap((file) =>
    keysIn(fs.readFileSync(file, 'utf8')).map((key) => ({ key, file: path.basename(file) }))
  );
  // Guards the search itself: finding almost nothing would pass for no reason.
  expect(used.length).toBeGreaterThan(200);
  expect(used.filter(({ key }) => t(key) === key)).toEqual([]);
});
