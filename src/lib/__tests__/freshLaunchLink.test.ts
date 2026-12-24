/**
 * A link that started the app is used once (Android). The edit that does it is
 * made to the generated MainActivity at prebuild, so it has to be listed, and it
 * has to stop the build when the generated file no longer matches.
 */
import * as fs from 'fs';
import * as path from 'path';

const { editMainActivity } = require('../../../plugins/withFreshLaunchLink');
const root = path.resolve(__dirname, '../../..');

/** The parts of the generated MainActivity.kt that the edit relies on. */
const GENERATED = `package com.example.app
import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    SplashScreenManager.registerOnActivity(this)
    super.onCreate(null)
  }
}
`;

test('the edit is listed in app.json', () => {
  const { expo } = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  expect(expo.plugins).toContain('./plugins/withFreshLaunchLink');
});

test('a restored screen, or a launch from recent apps, drops the link before the app starts', () => {
  const out: string = editMainActivity(GENERATED);
  expect(out).toContain('import android.content.Intent\n');
  expect(out).toContain('savedInstanceState != null ||');
  expect(out).toContain('Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0');
  expect(out.indexOf('setIntent(Intent(intent).setData(null))')).toBeGreaterThan(-1);
  expect(out.indexOf('setIntent(Intent(intent).setData(null))')).toBeLessThan(out.indexOf('super.onCreate('));
});

test('a link tapped while the app is still loading is kept', () => {
  expect(editMainActivity(GENERATED)).toContain(
    'override fun onNewIntent(intent: Intent) {\n    setIntent(intent)\n    super.onNewIntent(intent)\n  }'
  );
});

test('running it twice changes nothing more', () => {
  const once = editMainActivity(GENERATED);
  expect(editMainActivity(once)).toBe(once);
});

test.each([
  ['onCreate has another shape', GENERATED.replace('savedInstanceState: Bundle?', 'state: Bundle?')],
  ['the Bundle import is gone', GENERATED.replace('import android.os.Bundle\n', '')],
  ['there is already an onNewIntent', GENERATED.replace('class MainActivity', 'fun onNewIntent() {}\nclass MainActivity')],
])('stops the build when %s', (_, source) => {
  expect(() => editMainActivity(source)).toThrow('withFreshLaunchLink');
});
