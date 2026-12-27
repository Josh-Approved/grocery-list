/**
 * Updates over the air stay on, so a fix can reach phones without a store
 * release, and PRIVACY.md says what the check tells Expo.
 */
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

test('the app can receive updates, made for its own version', () => {
  const { expo } = JSON.parse(read('app.json'));
  expect(expo.updates.url).toMatch(/^https:\/\/u\.expo\.dev\//);
  expect(expo.updates.enabled).not.toBe(false);
  expect(expo.updates.checkAutomatically).not.toBe('NEVER');
  expect(expo.runtimeVersion).toEqual({ policy: 'appVersion' });
  expect(JSON.parse(read('eas.json')).build.production.channel).toBe('production');
});

test('the privacy page says what the update check sends', () => {
  const entry = read('PRIVACY.md').split('\n').find((line) => line.startsWith('- **Expo'));
  expect(entry).toMatch(/random ID/);
  expect(entry).toMatch(/internet address/);
  expect(entry).toMatch(/error message/);
});
