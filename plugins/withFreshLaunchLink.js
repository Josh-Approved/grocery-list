const { withMainActivity } = require('expo/config-plugins');

// Android: a link that started the app is used once.
//
// Android keeps that link with the app's screen and hands it over again when it
// restores the screen or reopens the app from recent apps, and React Native
// reports it as a new launch link. So something shared, then deleted, would be
// joined again. This edits the generated MainActivity so that:
//   - a restored screen, or a launch from recent apps, starts without the link;
//   - a link tapped while the app isn't loaded yet is kept (React Native drops
//     it at that moment, and only reads the screen's stored one afterwards).
// The iPhone doesn't repeat launch links, so there is nothing to do there.

const MARKER = 'withFreshLaunchLink';
const ON_CREATE = 'override fun onCreate(savedInstanceState: Bundle?) {';
const IMPORT_AFTER = 'import android.os.Bundle';

const CREATE_CODE = `
    // ${MARKER}: a link that started the app is used once.
    if (savedInstanceState != null ||
        (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
      setIntent(Intent(intent).setData(null))
    }`;

const NEW_INTENT_CODE = `// ${MARKER}: keep the newest link for when the app finishes loading.
  override fun onNewIntent(intent: Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }

  `;

/** Pure: MainActivity.kt in, edited MainActivity.kt out. Throws rather than
 *  letting a build ship without the edit. */
function editMainActivity(source) {
  if (source.includes(MARKER)) return source;
  const fail = (what) => {
    throw new Error(`${MARKER}: ${what} in MainActivity. Update plugins/${MARKER}.js.`);
  };
  if (source.split(ON_CREATE).length !== 2) fail('onCreate not found');
  if (!source.includes(IMPORT_AFTER)) fail(`"${IMPORT_AFTER}" not found`);
  if (/fun onNewIntent\b/.test(source)) fail('an onNewIntent is already there');

  return source
    .replace(IMPORT_AFTER, `import android.content.Intent\n${IMPORT_AFTER}`)
    .replace(ON_CREATE, () => `${NEW_INTENT_CODE}${ON_CREATE}${CREATE_CODE}`);
}

module.exports = function withFreshLaunchLink(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error(`${MARKER}: MainActivity is not Kotlin. Update plugins/${MARKER}.js.`);
    }
    cfg.modResults.contents = editMainActivity(cfg.modResults.contents);
    return cfg;
  });
};

module.exports.editMainActivity = editMainActivity;
