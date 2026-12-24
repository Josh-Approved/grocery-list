/**
 * PRIVACY.md says the app doesn't contact Expo after 1.0.15. That holds while
 * the update tool stays switched off and nothing in the app calls it. Changing
 * either one means changing the privacy page first.
 */
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '../../..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

test('the update tool is switched off in app.json', () => {
  const { expo } = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  expect(expo.updates.enabled).toBe(false);
});

test('nothing in the app imports the update tool', () => {
  const files = [path.join(root, 'App.tsx'), path.join(root, 'index.ts'), ...sources(path.join(root, 'src'))];
  const importing = files.filter((f) => /['"]expo-updates['"]/.test(fs.readFileSync(f, 'utf8')));
  expect(importing).toEqual([]);
});
