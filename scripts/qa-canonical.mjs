#!/usr/bin/env node
/**
 * Studio canonical-requirements linter.
 *
 * Source of truth lives in josh-approved-factory; this file is synced into each
 * app via scripts/sync-qa.mjs. Encodes the mechanically-checkable rules from
 * canonical-requirements.md and runs them against an app directory.
 *
 *   node qa-canonical.mjs                 # lint current dir
 *   node qa-canonical.mjs <app-dir>       # lint a specific dir
 *   node qa-canonical.mjs --json          # machine-readable output
 *   node qa-canonical.mjs --quiet         # only print failures
 *
 * Exit code: 0 if no FAIL results, 1 otherwise. WARN never fails the run.
 *
 * Per-app extensions:
 *   - <app>/qa/rules.mjs       — default-exported array of rule fns appended to canonical set
 *   - <app>/qa/baseline.json   — per-rule grandfathering, e.g.
 *       { "commits/fingerprint": "<sha>" }  — only commits AFTER this SHA are checked
 *       { "testing/enforce": true }         — promote a WARN tier to FAIL
 *       { "engagement/enforce": false }     — demote review-prompt/tip-jar wiring
 *                                             back to WARN (fresh scaffolds only;
 *                                             run-qa refuses to ship with it off)
 *       { "<rule-id>/skip": true }          — disable a rule for a deliberate design, or
 *       { "<rule-id>/skip": ["Foo.tsx"] }   — exempt specific files (path fragments)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve, relative, dirname } from 'node:path';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

// ---------- args ----------

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));
// --self-test needs no app; everything else must name a real one (app-dir.mjs).
// This file lives at scripts/qa/ in the factory but is synced to scripts/ in an
// app, while app-dir.mjs sits in scripts/qa/ in both homes — so try each.
async function loadResolveAppDir() {
  for (const rel of ['./app-dir.mjs', './qa/app-dir.mjs']) {
    const url = new URL(rel, import.meta.url);
    if (existsSync(url)) return (await import(url.href)).resolveAppDir;
  }
  console.error('qa-canonical: app-dir.mjs not found next to this script — re-run: node scripts/sync.mjs qa <app>');
  process.exit(2);
}
const appDir = flags.has('--self-test') ? process.cwd() : (await loadResolveAppDir())(positional[0], 'qa-canonical');
const json = flags.has('--json');
const quiet = flags.has('--quiet');

if (!existsSync(appDir)) {
  console.error(`App directory does not exist: ${appDir}`);
  process.exit(2);
}

// ---------- helpers ----------

const PASS = 'pass';
const WARN = 'warn';
const FAIL = 'fail';
const SKIP = 'skip';

const r = (id, severity, message, detail) => ({ id, severity, message, detail });
const pass = (id, message) => r(id, PASS, message);
const warn = (id, message, detail) => r(id, WARN, message, detail);
const fail = (id, message, detail) => r(id, FAIL, message, detail);
const skip = (id, message) => r(id, SKIP, message);

const readText = (p) => {
  try { return readFileSync(p, 'utf8'); } catch { return null; }
};
const readJson = (p) => {
  const t = readText(p);
  if (t == null) return null;
  try { return JSON.parse(t); } catch { return null; }
};
const exists = (p) => existsSync(p);

const isGitRepo = exists(join(appDir, '.git'));

const gitTrackedFiles = (() => {
  if (!isGitRepo) return null;
  try {
    const out = execSync('git ls-files', { cwd: appDir, encoding: 'utf8' });
    return new Set(out.split(/\r?\n/).filter(Boolean));
  } catch { return null; }
})();

const baseline = readJson(join(appDir, 'qa', 'baseline.json')) || {};

// Shipgate opt-in (canon § QA & testing, rollout = codify -> backfill -> shipgate).
// The three testing-tier rules are WARN during codify/backfill so surfacing a
// gap never reds an app's CI before its tests exist. Once an app is backfilled
// green, set `"testing/enforce": true` in its qa/baseline.json to PROMOTE those
// rules to FAIL (the ship-gate) — per-app, so a backfilled app can't regress
// while a not-yet-backfilled app stays advisory. `testWarn` is the chosen
// severity for those rules.
const enforceTesting = baseline['testing/enforce'] === true;
const testWarn = (id, message, detail) => (enforceTesting ? fail : warn)(id, message, detail);

const COMMIT_DELIM = '----QA-COMMIT-END----';
const gitLogCommits = (range) => {
  if (!isGitRepo) return null;
  try {
    const r = range || 'HEAD';
    const cmd = `git log ${r} --pretty=format:%H%n%an%n%ae%n%B%n${COMMIT_DELIM}`;
    const out = execSync(cmd, { cwd: appDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    return out.split(COMMIT_DELIM).map((s) => s.trim()).filter(Boolean);
  } catch { return null; }
};

const detectSurface = () => {
  if (exists(join(appDir, 'app.json')) && readJson(join(appDir, 'package.json'))?.dependencies?.expo) return 'rn';
  if (exists(join(appDir, 'manifest.json'))) {
    const m = readJson(join(appDir, 'manifest.json'));
    if (m?.manifest_version) return 'chrome-extension';
  }
  return 'unknown';
};
const surface = detectSurface();

// ---------- rules: repo hygiene ----------

const ruleLicense = () => {
  const p = join(appDir, 'LICENSE');
  if (!exists(p)) return fail('repo/license-exists', 'LICENSE file missing at repo root');
  // The holder matters as much as the presence. create-expo-app ships its own
  // LICENSE (Copyright (c) 650 Industries, Inc.) and bootstrap-app.mjs only
  // wrote ours when the file was absent — so tend and home-maintenance both
  // published Expo's copyright on studio code until 2026-07-30.
  const text = readText(p) || '';
  const copyright = text.split(/\r?\n/).find((l) => /copyright/i.test(l)) || '';
  if (!/Josh Williams/i.test(copyright)) {
    return fail('repo/license-holder', 'LICENSE does not name the studio as copyright holder', [copyright.trim() || '(no copyright line)']);
  }
  return pass('repo/license-exists', 'LICENSE present and held by the studio');
};

const rulePrivacy = () => {
  const p = join(appDir, 'PRIVACY.md');
  if (!exists(p)) return fail('repo/privacy-md-exists', 'PRIVACY.md missing at repo root');
  const text = readText(p) || '';
  if (text.trim().length < 200) return warn('repo/privacy-md-substantive', 'PRIVACY.md is unusually short — confirm it actually states what stays on-device');
  return pass('repo/privacy-md-exists', 'PRIVACY.md present');
};

const README_REQUIRED_HINTS = [
  { key: 'install', re: /install|clone|npm|pnpm|yarn|expo start|load unpacked/i, label: 'How to run / install' },
  { key: 'privacy', re: /privacy|on[- ]device|stays on/i, label: 'Privacy posture' },
  { key: 'license', re: /license|MIT|Apache/i, label: 'License' },
  { key: 'feedback', re: /feedback|email|@/i, label: 'Feedback / funding' },
];
const ruleReadme = () => {
  const p = join(appDir, 'README.md');
  if (!exists(p)) return fail('repo/readme-exists', 'README.md missing at repo root');
  const text = readText(p) || '';
  const missing = README_REQUIRED_HINTS.filter((h) => !h.re.test(text)).map((h) => h.label);
  if (missing.length > 0) return warn('repo/readme-sections', `README.md may be missing sections: ${missing.join(', ')}`);
  return pass('repo/readme-exists', 'README.md present and looks complete');
};

// `store-assets/production-packet.md` is generated by the factory's
// production-packet.mjs and is addressed to Josh: Play Console / App Store
// Connect deep links, the studio's Play developer id, and factory build
// commands. It sat tracked in the PUBLIC workout-timer repo until 2026-07-30.
const LEAK_FILES = ['CLAUDE.md', '.claude', 'STORE_LISTING.md', 'store-assets/production-packet.md'];
const LEAK_GLOBS = [/\.p8$/, /service-account.*\.json$/i];

// Pure core (self-tested): the tracked paths that must never be committed.
export function detectLeakFiles(tracked) {
  const leaks = [];
  for (const f of tracked) {
    if (LEAK_FILES.includes(f) || LEAK_FILES.some((d) => f.startsWith(`${d}/`))) leaks.push(f);
    else if (LEAK_GLOBS.some((re) => re.test(f))) leaks.push(f);
  }
  return leaks;
}

const ruleLeakFilesNotTracked = () => {
  if (gitTrackedFiles == null) return skip('repo/leak-files', 'Not a git repo or git unavailable');
  const leaks = detectLeakFiles([...gitTrackedFiles]);
  if (leaks.length) return fail('repo/leak-files', 'Files that must not be tracked are committed', leaks);
  return pass('repo/leak-files', 'No CLAUDE.md / .claude/ / STORE_LISTING.md / *.p8 / service-account JSON tracked');
};

// `qa/captures/` is device-matrix build output — the framed PNGs, raw shots and
// hierarchy dumps a capture run regenerates every time. workout-timer tracked
// it in its PUBLIC repo (ticket wt-captures-tracked-in-git) and the cost was not
// cosmetic: every matrix run left the working tree dirty, which fails the
// release train's clean-tree preflight, so that app could not ride the train.
// repo/leak-files covers secrets and studio-internal context, not generated
// output, so this went unchecked fleet-wide. The QA tree convention (factory
// CLAUDE.md § QA tree convention) is explicit that `qa/captures/` is gitignored.
const BUILD_OUTPUT_DIRS = ['qa/captures'];

// Pure core (self-tested): tracked paths that are regenerated build output.
export function detectTrackedBuildOutput(tracked) {
  return tracked.filter((f) => BUILD_OUTPUT_DIRS.some((d) => f === d || f.startsWith(`${d}/`)));
}

const ruleBuildOutputNotTracked = () => {
  const id = 'repo/build-output-tracked';
  if (gitTrackedFiles == null) return skip(id, 'Not a git repo or git unavailable');
  const tracked = detectTrackedBuildOutput([...gitTrackedFiles]);
  if (tracked.length) {
    return fail(id,
      'Generated capture output is committed — every device-matrix run will dirty the working tree and fail the release train\'s clean-tree preflight. Untrack it (git rm -r --cached qa/captures) and keep it gitignored',
      tracked.slice(0, 10));
  }
  return pass(id, 'No qa/captures build output tracked');
};

// ---------- rules: AI/Claude fingerprint in tracked text ----------

const TEXT_EXTENSIONS = /\.(md|txt|json|js|jsx|ts|tsx|html|css|yml|yaml)$/i;
const trackedTextFiles = () => {
  if (gitTrackedFiles == null) return [];
  return [...gitTrackedFiles].filter((f) => TEXT_EXTENSIONS.test(f));
};

const FINGERPRINT_PATTERNS = [
  { re: /Co-?Authored-?By:\s*(Claude|Anthropic)/i, label: 'Co-Authored-By trailer' },
  { re: /Generated with \[?Claude/i, label: '"Generated with Claude" footer' },
  { re: /Generated by Anthropic/i, label: '"Generated by Anthropic"' },
];

const AI_TELL_PHRASES = [
  'leveraged', 'leveraging', 'harnessed', 'harnessing',
  'comprehensive', 'robust', 'carefully crafted', 'meticulously',
  'delve into', 'tapestry', 'realm of', "in today's fast-paced",
  'navigating the landscape', 'plethora of',
];

const ruleNoFingerprintInTracked = () => {
  const files = trackedTextFiles();
  if (!files.length) return skip('copy/fingerprint-tracked', 'No tracked text files');
  const hits = [];
  for (const f of files) {
    const text = readText(join(appDir, f));
    if (!text) continue;
    for (const p of FINGERPRINT_PATTERNS) {
      if (p.re.test(text)) hits.push(`${f}: ${p.label}`);
    }
  }
  if (hits.length) return fail('copy/fingerprint-tracked', 'AI/Claude fingerprint in tracked files', hits);
  return pass('copy/fingerprint-tracked', 'No Claude/Anthropic fingerprint in tracked files');
};

const USER_FACING_FILES = ['README.md', 'PRIVACY.md'];
const ruleNoAiTellsInUserFacing = () => {
  const hits = [];
  for (const rel of USER_FACING_FILES) {
    const p = join(appDir, rel);
    if (!exists(p)) continue;
    const text = (readText(p) || '').toLowerCase();
    for (const phrase of AI_TELL_PHRASES) {
      if (text.includes(phrase)) hits.push(`${rel}: "${phrase}"`);
    }
  }
  if (hits.length) return warn('copy/ai-tell-phrases', 'AI-tell phrases in user-facing copy', hits);
  return pass('copy/ai-tell-phrases', 'No AI-tell phrases detected in README/PRIVACY');
};

// canonical-voice.md § Retired phrases is the one voice canon, but nothing
// enforced it per-commit over the public repos' user-facing copy — the voice
// reviewer only reads it at ship-review, which is advisory, so a retired phrase
// rides all the way to LIVE (tally's published README advertised "on-device AI
// receipt reading"). This is the README/PRIVACY sibling of the store-payload
// lint, over the same two files as `copy/ai-tell-phrases`.
//
// WARN by default (codify → backfill → shipgate, like the testing/i18n/theme
// tiers); promote per-app to FAIL with `"voice/enforce": true` in
// qa/baseline.json once that repo's copy is backfilled clean.
//
// Deliberately NOT flagged, because canon carves them out and a rule that cries
// wolf gets ignored: `no analytics` / `no telemetry`, retired only as a TOP-LEVEL
// claim — the granular variants inside a privacy proof-bullet list are canon-
// approved and that is how every app's PRIVACY.md uses them; and `no server
// round-trips`, which canon keeps as a technical detail in a Privacy section.
const enforceVoice = baseline['voice/enforce'] === true;
const voiceSev = (id, message, detail) => (enforceVoice ? fail : warn)(id, message, detail);

const RETIRED_VOICE_PHRASES = [
  { re: /\b(?:100%\s+)?on[- ]device\b/i, label: 'on-device', fix: 'Your data stays with you' },
  // Literally canon's phrase. NOT widened to "on your phone" — that catches dev
  // setup lines ("the Expo Go app on your phone") and factual Privacy detail,
  // and widening the retired list is a /reconcile-canon decision, not a lint's.
  { re: /\bon (?:your|the) device\b/i, label: 'on your device', fix: 'Your data stays with you' },
  { re: /\bruns? locally\b/i, label: 'runs locally', fix: 'Your data stays with you' },
  { re: /\bnothing leaves (?:your|the)\b/i, label: 'nothing leaves your device', fix: 'Your data stays with you' },
  // "no server round-trips" stays legal as a Privacy-section technical detail.
  { re: /\bno servers?\b(?!\s+round[- ]trip)/i, label: 'no servers', fix: 'No tracking + No accounts + Your data stays with you' },
  { re: /\b(?:doesn'?t|does not) follow you around\b/i, label: "doesn't follow you around", fix: 'No tracking' },
  { re: /\bsmall (?:tools|apps)\b/i, label: 'small tools', fix: 'does one job and does it well' },
];

/**
 * Pure core (self-tested). Returns the retired-phrase hits in one file's text.
 *
 * `free` is the delicate one: canon retires it only as the bare COST claim and
 * explicitly keeps the compounds ("free, open source", "free to use", "ad-free",
 * and third-party descriptions like "free, public infrastructure"). So it is
 * matched narrowly — only the two shapes that really are the cost claim: `free`
 * in predicate position ("every feature is free") and `Free` opening a line
 * ("Free on the App Store"). The app's own name is exempt, so Free Workout
 * Timer's README never flags its own title.
 */
function detectRetiredVoicePhrases(text, appName = '') {
  const hits = [];
  for (const p of RETIRED_VOICE_PHRASES) {
    const m = text.match(p.re);
    if (m) hits.push(`"${p.label}" → ${p.fix}`);
  }

  const BLESSED_FREE = /^\s*(?:,\s*)?(?:and\s+)?(?:open[- ]source|to use|of charge|public|software|forever)\b/i;
  const freeHit = (rest) => !BLESSED_FREE.test(rest);
  const name = appName.trim().toLowerCase();

  let bareFree = false;
  const predicate = /\b(?:is|are|it'?s|stays|remains)\s+free\b(.*)$/im.exec(text);
  if (predicate && freeHit(predicate[1])) bareFree = true;
  for (const line of text.split('\n')) {
    const lead = /^\s*#*\s*free\b(.*)$/i.exec(line);
    if (!lead) continue;
    const stripped = line.replace(/^\s*#*\s*/, '').toLowerCase();
    if (name && stripped.startsWith(name)) continue; // the app's own title
    if (freeHit(lead[1])) bareFree = true;
  }
  if (bareFree) hits.push('"Free" alone as the cost claim → No paywall');
  return hits;
}

/**
 * Pure core (self-tested). Returns the STRING LITERALS in one TS/JS source.
 *
 * The i18n modules are user-facing copy that happens to live in code, so the
 * voice lint has to read them — but scanning raw source cries wolf on
 * identifiers and comments (`freeformNote`, a `// runs locally` dev note). So
 * only the literals are handed to the phrase detector: single, double and
 * template quotes, with `${…}` interpolations and escapes flattened to a space
 * so a phrase can never be stitched together across an expression boundary.
 * Line and block comments are skipped. A regex literal containing a quote can
 * confuse the scan — none of the i18n modules carry one, and the failure mode
 * is a missed hit in a WARN-tier rule, never a false FAIL.
 */
function extractStringLiterals(source) {
  const out = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch !== "'" && ch !== '"' && ch !== '`') {
      i++;
      continue;
    }
    const quote = ch;
    i++;
    let buf = '';
    while (i < n && source[i] !== quote) {
      if (source[i] === '\\') {
        const next = source[i + 1];
        buf += next === undefined || next === 'n' || next === 't' || next === 'r' ? ' ' : next;
        i += 2;
        continue;
      }
      if (quote === '`' && source[i] === '$' && source[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < n && depth > 0) {
          if (source[i] === '{') depth++;
          else if (source[i] === '}') depth--;
          i++;
        }
        buf += ' ';
        continue;
      }
      buf += source[i];
      i++;
    }
    i++;
    if (buf.trim()) out.push(buf);
  }
  return out;
}

// The i18n string modules ARE user-facing copy — every one of these strings is
// read by a person inside the app, in six languages. Scanning only
// README/PRIVACY is why the retired cost claim "Free" survived in seven of
// workout-timer's locale titles for 17 days after the store rename
// (workout-timer-20260712-2): the English copy was corrected, the translations
// were not, and no lint looked.
//
// Scope is the APP-OWNED copy. The shell's own strings are overwrite-synced
// from templates/app-shell/i18n/, identical in every app and not an app's to
// fix — reporting them here would hand all eight repos the same three
// unfixable hits, which is exactly how a rule stops being read and how
// `voice/enforce` never gets promoted to FAIL. Shell copy is a factory
// finding, raised as a factory ticket against the template.
const SHELL_OWNED_I18N = new Set([
  'shellStrings.ts',
  'shellLocales.ts',
  'index.ts',
  'localePreference.ts',
]);

const i18nCopyFiles = () => {
  const dir = join(appDir, 'src', 'i18n');
  if (!exists(dir)) return [];
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|spec)\./.test(f) && !SHELL_OWNED_I18N.has(f))
    .sort()
    .map((f) => `src/i18n/${f}`);
};

const ruleNoRetiredVoicePhrases = () => {
  const id = 'copy/retired-voice-phrases';
  const appName =
    readJson(join(appDir, 'app.json'))?.expo?.name ||
    readJson(join(appDir, 'manifest.json'))?.name ||
    '';
  const hits = [];
  let looked = false;
  for (const rel of USER_FACING_FILES) {
    const p = join(appDir, rel);
    if (!exists(p)) continue;
    looked = true;
    for (const h of detectRetiredVoicePhrases(readText(p) || '', appName)) hits.push(`${rel}: ${h}`);
  }
  for (const rel of i18nCopyFiles()) {
    looked = true;
    const literals = extractStringLiterals(readText(join(appDir, rel)) || '');
    for (const h of detectRetiredVoicePhrases(literals.join('\n'), appName)) hits.push(`${rel}: ${h}`);
  }
  if (!looked) return skip(id, 'No README/PRIVACY or i18n copy to scan');
  if (hits.length) {
    return voiceSev(id, 'Retired voice phrases in user-facing copy (canonical-voice.md § Retired phrases)', hits);
  }
  return pass(id, 'No retired voice phrases in README/PRIVACY or i18n copy');
};

// ---------- rules: commit history ----------

const ruleNoFingerprintInCommits = () => {
  if (!isGitRepo) return skip('commits/fingerprint', 'No git history available');
  const baselineSha = baseline['commits/fingerprint'];
  const range = baselineSha ? `${baselineSha}..HEAD` : null;
  const commits = gitLogCommits(range);
  if (commits == null) return skip('commits/fingerprint', 'git log unavailable');
  if (!commits.length) {
    return pass('commits/fingerprint', baselineSha
      ? `No new commits since baseline ${baselineSha.slice(0, 7)}`
      : 'No commits');
  }
  const hits = [];
  for (const c of commits) {
    const [sha, , email, ...msgLines] = c.split('\n');
    const msg = msgLines.join('\n');
    for (const p of FINGERPRINT_PATTERNS) {
      if (p.re.test(msg)) hits.push(`${sha.slice(0, 7)}: ${p.label}`);
    }
    if (/anthropic\.com|claude\.ai/i.test(email || '')) hits.push(`${sha.slice(0, 7)}: author email = ${email}`);
  }
  if (hits.length) return fail('commits/fingerprint', 'Claude/Anthropic fingerprint in commit history', hits);
  const scope = baselineSha ? ` since baseline ${baselineSha.slice(0, 7)}` : '';
  return pass('commits/fingerprint', `Commit history is clean${scope}`);
};

// ---------- rules: funding & feedback ----------

const ruleFeedbackMailto = () => {
  const files = trackedTextFiles().map((f) => join(appDir, f));
  for (const f of files) {
    const t = readText(f);
    if (t && /mailto:[^"'\s)>\]]+/i.test(t)) return pass('funding/feedback-mailto', 'mailto: feedback link found');
  }
  return warn('funding/feedback-mailto', 'No mailto: feedback link found in tracked source — required by canonical');
};

// ---------- rules: telemetry / analytics SDKs ----------

const ANALYTICS_PACKAGES = [
  'firebase', '@firebase/analytics', '@react-native-firebase/analytics',
  'amplitude-js', '@amplitude/analytics-browser', 'react-native-amplitude-analytics',
  'posthog-js', 'posthog-react-native',
  'mixpanel', 'mixpanel-browser', 'mixpanel-react-native',
  '@segment/analytics-next', '@segment/analytics-react-native',
  '@sentry/react-native', '@sentry/browser',
  'react-native-google-analytics-bridge',
];
const rulePackageJsonNoAnalytics = () => {
  const pkg = readJson(join(appDir, 'package.json'));
  if (!pkg) return skip('telemetry/no-analytics-deps', 'No package.json');
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const hits = ANALYTICS_PACKAGES.filter((name) => Object.keys(deps).some((d) => d === name || d.startsWith(`${name}/`)));
  if (hits.length) return fail('telemetry/no-analytics-deps', 'Analytics/telemetry SDKs in dependencies', hits);
  return pass('telemetry/no-analytics-deps', 'No analytics SDKs in dependencies');
};

// ---------- rules: cross-platform functional parity (RN src) ----------
//
// Enforces canonical-requirements.md § Cross-platform functional parity: a
// user-facing action that exists on only one platform is an unshipped feature,
// not a scoped one. These rules catch the mechanical tells of that defect in an
// app's src/. Surfaced by packing-list shipping trip delete/rename/duplicate
// reachable only on iOS (ActionSheetIOS + Alert.prompt + `Platform.OS !== 'ios'
// return` guards) because nothing mechanical caught the pattern.

const SRC_EXTENSIONS = /\.(jsx?|tsx?)$/i;
// A test/spec file or anything under a __tests__ dir. Test files are not
// shippable UI: they legitimately carry literal strings ("Settings"), fixed
// sizes, no empty states, etc., so every CONTENT rule (i18n, ux, parity, size)
// must skip them or it false-positives on the RNTL exemplar (found 2026-07-08,
// T3 backfill). Defined here so srcSourceFiles can exclude by default.
const TEST_FILE_RE = /(?:\.(?:test|spec)\.[jt]sx?$)|(?:[\\/]__tests__[\\/])/;

// Walk <app>/src for source files. Plain fs walk (not git) so it works on a
// fresh checkout / pre-commit; src/ is always tracked in our apps anyway.
// Excludes test files by default (they aren't shippable source); pass
// { includeTests: true } for the rule that counts them (trust-core-covered).
const srcSourceFiles = ({ includeTests = false } = {}) => {
  const root = join(appDir, 'src');
  if (!exists(root)) return [];
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        walk(p);
      } else if (SRC_EXTENSIONS.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(root);
  return includeTests ? out : out.filter((f) => !TEST_FILE_RE.test(f));
};

// Strip line + block comments so a banned name mentioned in a doc comment
// (e.g. packing-list's Dialogs.tsx documenting that it "replaces ActionSheetIOS
// and Alert.prompt") never false-positives. String/template literals are KEPT —
// the import-source rule needs the 'react-native' specifier and the Platform.OS
// rule needs the 'ios'/'android' literals to match. We stay string-aware only so
// a `//` or `/*` *inside* a string isn't mistaken for a comment. Newlines are
// preserved so reported line numbers stay accurate. Crude but sufficient: the
// goal is to avoid matching prose, not to parse JS.
const stripComments = (text) => {
  let out = '';
  let i = 0;
  const n = text.length;
  let state = 'code'; // code | line | block | sq | dq | tpl
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (ch === "'") { state = 'sq'; out += ch; i += 1; continue; }
      if (ch === '"') { state = 'dq'; out += ch; i += 1; continue; }
      if (ch === '`') { state = 'tpl'; out += ch; i += 1; continue; }
      out += ch; i += 1; continue;
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += ch; }
      i += 1; continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; i += 2; continue; }
      if (ch === '\n') out += ch; // keep line count stable
      i += 1; continue;
    }
    // inside a string / template literal: keep the content verbatim
    if (ch === '\\') { out += ch + (next ?? ''); i += 2; continue; } // keep escaped char
    if (state === 'sq' && ch === "'") { state = 'code'; out += ch; i += 1; continue; }
    if (state === 'dq' && ch === '"') { state = 'code'; out += ch; i += 1; continue; }
    if (state === 'tpl' && ch === '`') { state = 'code'; out += ch; i += 1; continue; }
    out += ch; i += 1;
  }
  return out;
};

const BANNED_IMPORT_NAMES = ['ActionSheetIOS', 'PushNotificationIOS', 'Settings'];

// Match named imports from 'react-native' and pull out the bound names. Catches
//   import { Settings, X } from 'react-native'
//   import RN, { ActionSheetIOS } from 'react-native'
// across multiple lines. We only flag the banned names when the source module
// is literally 'react-native' (RN's built-in Settings is the trap; an app's own
// ./Settings screen import is fine).
const RN_NAMED_IMPORT_RE = /import\s+(?:[A-Za-z0-9_$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]react-native['"]/g;

const ruleNoIosOnlyImports = () => {
  if (surface !== 'rn') return skip('parity/no-ios-only-imports', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('parity/no-ios-only-imports', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    const rel = relative(appDir, f);
    let m;
    RN_NAMED_IMPORT_RE.lastIndex = 0;
    while ((m = RN_NAMED_IMPORT_RE.exec(code)) !== null) {
      const named = m[1]
        .split(',')
        .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
        .filter(Boolean);
      for (const name of named) {
        if (BANNED_IMPORT_NAMES.includes(name)) {
          hits.push(`${rel}: imports { ${name} } from 'react-native'`);
        }
      }
    }
  }
  if (hits.length) {
    return fail('parity/no-ios-only-imports',
      "iOS-only RN APIs imported in src/ — break a feature on Android (use a cross-platform primitive)", hits);
  }
  return pass('parity/no-ios-only-imports', "No ActionSheetIOS / PushNotificationIOS / RN built-in Settings imports in src/");
};

const ruleNoAlertPrompt = () => {
  if (surface !== 'rn') return skip('parity/no-alert-prompt', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('parity/no-alert-prompt', 'No src/ source files');
  // Alert.prompt( — does not exist on Android (silently undefined), so any text
  // input it gathers is simply unreachable there. Optional whitespace before
  // the paren; comments/strings already stripped.
  const ALERT_PROMPT_RE = /\bAlert\s*\.\s*prompt\s*\(/;
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    if (ALERT_PROMPT_RE.test(code)) hits.push(`${relative(appDir, f)}: Alert.prompt(...)`);
  }
  if (hits.length) {
    return fail('parity/no-alert-prompt',
      'Alert.prompt() in src/ — does not exist on Android (silently undefined); use a cross-platform prompt', hits);
  }
  return pass('parity/no-alert-prompt', 'No Alert.prompt() calls in src/');
};

// A custom full-screen pane that traps screen readers (accessibilityViewIsModal)
// must also MOVE screen-reader focus into itself on present. A native Modal does
// that automatically; a custom pane does not, and without it VoiceOver/TalkBack
// focus lands on an arbitrary mid-pane element (defect home-maintenance-20260719-1
// — VO opened the Timing pane focused on a "Stop after" chip).
const rulePaneFocus = () => {
  if (surface !== 'rn') return skip('a11y/pane-focus', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('a11y/pane-focus', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    // A NATIVE <Modal> moves screen-reader focus itself — only CUSTOM panes
    // (accessibilityViewIsModal on a plain view, no Modal in the file) must
    // manage focus by hand.
    if (
      /\baccessibilityViewIsModal\b/.test(code) &&
      !/<Modal[\s>]/.test(code) &&
      !/\bsetAccessibilityFocus\b/.test(code)
    ) {
      hits.push(`${relative(appDir, f)}: custom pane (accessibilityViewIsModal, no native Modal) without setAccessibilityFocus`);
    }
  }
  if (hits.length) {
    return fail('a11y/pane-focus',
      'Custom modal pane (accessibilityViewIsModal) without screen-reader focus management — move focus to the pane title on present (reference: DrilldownSheet)', hits);
  }
  return pass('a11y/pane-focus', 'Every accessibilityViewIsModal surface manages screen-reader focus');
};

// One native gesture handler per scroll view. A scrolling list that brings its
// own `Gesture.Native()` — ReorderableList does, and SortableList wraps it —
// must never be wrapped in a GestureDetector, because a GestureDetector attaches
// to the first native view beneath it, which is that same scroll view. Two
// native-view handlers on one Android ScrollView are NOT simultaneous with each
// other: when the second activates, gesture-handler cancels the first, and a
// cancelled native handler sends ACTION_CANCEL into the ScrollView, which drops
// the drag and ignores the rest of the swipe — the list simply stops scrolling.
// iOS scrolls from UIScrollView's own recognizer, so it hides there completely.
//
// Cost of learning this the hard way: defect workout-timer-20260912-1 — the
// timer list was unscrollable on every phone-sized Android screen for months,
// and the nightly state-survival flow read the off-screen row as LOST STATE
// (defect workout-timer-20260719-1), so it was chased as a persistence bug.
// The fix is to hand the extra gesture to the list's OWN pan (`panGesture`),
// never to wrap the list.
const ruleOneNativeHandler = () => {
  if (surface !== 'rn') return skip('gesture/one-native-handler', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('gesture/one-native-handler', 'No src/ source files');
  // Scrolling containers that already bring their own Gesture.Native().
  const OWNS_NATIVE = ['ReorderableList', 'NestedReorderableList', 'SortableList', 'ScrollViewContainer'];
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    const where = relative(appDir, f);

    // (a) The call site: the retired SortableList `gesture` prop, which existed
    //     only to be wrapped. Brace-aware, because the opening tag spans lines
    //     and its attribute expressions contain `>` (arrow functions).
    for (let i = code.indexOf('<SortableList'); i >= 0; i = code.indexOf('<SortableList', i + 1)) {
      if (/\bgesture\s*=/.test(openingTag(code, i))) {
        hits.push(`${where}: <SortableList gesture={…}> — retired prop; hand it to the list as panGesture instead`);
        break;
      }
    }

    // (b) The component: a GestureDetector whose CHILD is one of those lists,
    //     named either directly or through a single {identifier} child (the
    //     shape the defect actually shipped in). A GestureDetector elsewhere in
    //     the file — over a row, a card, a sheet — is left alone: it attaches to
    //     that view, not to the scroll view.
    for (let i = code.indexOf('<GestureDetector'); i >= 0; i = code.indexOf('<GestureDetector', i + 1)) {
      const rest = code.slice(i + openingTag(code, i).length);
      const child = rest.match(/^\s*(?:<([A-Za-z_$][\w$]*)|\{\s*([A-Za-z_$][\w$]*)\s*\})/);
      if (!child) continue;
      let tag = child[1];
      if (!tag && child[2]) {
        // {list} — resolve the binding to the root tag of the element it holds.
        const decl = code.match(new RegExp(`\\b(?:const|let|var)\\s+${child[2]}\\b[^;]*?<([A-Za-z_$][\\w$]*)`, 's'));
        tag = decl && decl[1];
      }
      if (tag && OWNS_NATIVE.includes(tag)) {
        hits.push(`${where}: <GestureDetector> wraps <${tag}>, which owns its own Gesture.Native()`);
        break;
      }
    }
  }
  if (hits.length) {
    return fail('gesture/one-native-handler',
      'A scrolling list that owns its own native gesture handler is wrapped in a GestureDetector — the second native handler cancels the first and Android stops scrolling. Pass the gesture as the list\'s own panGesture (reference: workout-timer TimerListScreen + usePullRevealFooter listPanGesture)', hits);
  }
  return pass('gesture/one-native-handler', 'No scrolling list carries two native gesture handlers');
};

// A short sound cue (a beep, a tick, a bell) must keep its player. expo-audio
// reports `didJustFinish` the moment the decoder reaches the end of the file,
// and on Android that is while the tone is still sitting in the deep-buffer
// output (largest on Samsung phones): releasing the player there throws the
// sound away before the speaker ever gets it. The voice path (expo-speech) is
// separate and keeps working, which is exactly what makes the bug read like
// "only the voice prompts work" from the outside.
//
// Cost of learning this the hard way: defect workout-timer-20261018-1 — every
// non-voice cue silent on a Galaxy S24 for a release, with nothing in the
// diagnostic log. The fix is one player per cue, rewound and replayed, plus a
// tail of silence in the generated tone (reference: workout-timer AudioEngine).
const ruleKeepCuePlayers = () => {
  if (surface !== 'rn') return skip('audio/keep-cue-players', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('audio/keep-cue-players', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw || !/\bcreateAudioPlayer\b/.test(raw)) continue;
    const code = stripComments(raw);
    const where = relative(appDir, f);
    // A status listener that releases the player on its own finished report.
    const m = code.match(/didJustFinish[\s\S]{0,400}?\.remove\(\)/);
    if (m) {
      hits.push(`${where}: a playbackStatusUpdate listener calls .remove() on didJustFinish — the Android output buffer is still draining the tone`);
    }
  }
  if (hits.length) {
    return fail('audio/keep-cue-players',
      'A sound player is released the moment it reports finished; on Android the tone is still in the output buffer and is cut off or silent. Keep one player per cue and replay it with seekTo(0) + play() (reference: workout-timer src/audio/AudioEngine.ts)', hits);
  }
  return pass('audio/keep-cue-players', 'No sound player is released on its own finished report');
};

// Voice Control users speak what they SEE: "tap Save". iOS matches the spoken
// phrase against the accessibility label, so a label that does not begin with
// the control's visible text makes that control unspeakable — the user reads
// "Speichern", says it, and nothing happens, because the label is
// "Timer speichern".
//
// This is the gate behind the published Voice Control claim
// (A11Y_CLAIM_GATES.supportsVoiceControl). Until 2026-08-22 it was the ONE
// claimed accessibility feature resting on a written proof line rather than a
// mechanical check.
//
// It MUST resolve t() keys per locale, and that is the whole reason the rule was
// hard to build: an English-only or source-level check is worse than useless
// here, because these divergences are word-order ones that only surface in
// verb-final languages. All three of workout-timer's findings read perfectly in
// English and break in German and Japanese.
//
// WHAT IT DELIBERATELY CANNOT DO — reported as REVIEW, never as a failure:
//   - resolve runtime-composed visible text (`{item.name}`, `formatTime(...)`),
//   - know whether a <Text> is actually on screen,
//   - model Apple's own fuzzy matching, which may rescue a borderline case.
// Counting REVIEW as a failure would fail dozens of call sites that are very
// likely correct at runtime; counting it as proof would silently exempt most of
// the fleet. So it is surfaced in the detail and excluded from the verdict.
const VC_PRESSABLE_TAGS = new Set([
  'Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback',
  'Button', 'AnimatedPressable',
]);
const VC_TEXTISH_TAGS = new Set(['Text', 'Animated.Text']);
const VOICE_LOCALES = ['es', 'de', 'fr', 'it', 'pt-BR', 'ja'];

const normSpoken = (s) => String(s)
  .toLowerCase()
  .replace(/[‘’']/g, '')
  .replace(/[^\p{L}\p{N}\s]/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const ruleVoiceControlNameMatch = () => {
  const id = 'a11y/voice-control-name-match';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);

  let ts;
  try {
    ts = createRequire(join(appDir, 'package.json'))('typescript');
  } catch {
    // Without a parser this rule cannot produce a verdict. Say so — a silent
    // pass here would certify the Voice Control claim off nothing at all.
    return skip(id, 'typescript is not resolvable from this app — cannot parse JSX (run npm install)');
  }

  // ---- dictionaries: en + every canonical locale, deep-merged the way the app
  // resolves them at runtime. A locale we cannot load is skipped, not guessed.
  const deepMerge = (a, b) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b || {})) {
      const cur = out[k];
      out[k] = v && typeof v === 'object' && cur && typeof cur === 'object' ? deepMerge(cur, v) : v;
    }
    return out;
  };
  const loadTsModule = (file) => {
    const src = readText(file);
    if (src == null) return null;
    const js = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function('exports', 'module', 'require', js)(mod.exports, mod, () => ({}));
    return mod.exports;
  };
  const i18n = (p) => join(appDir, 'src', 'i18n', p);
  const dicts = {};
  try {
    const shell = loadTsModule(i18n('shellStrings.ts'))?.SHELL_STRINGS || {};
    const app = loadTsModule(i18n('appStrings.ts'))?.APP_STRINGS || {};
    const shellLocales = loadTsModule(i18n('shellLocales.ts'))?.SHELL_LOCALES || {};
    const base = deepMerge(shell, app);
    dicts.en = base;
    for (const loc of VOICE_LOCALES) {
      const domain = loadTsModule(i18n(`${loc}.ts`))?.default;
      if (!domain && !shellLocales[loc]) continue;
      dicts[loc] = deepMerge(base, deepMerge(shellLocales[loc] || {}, domain || {}));
    }
  } catch (e) {
    return skip(id, `Could not load this app's i18n dictionaries (${e.message}) — a per-locale check is the whole point, so no verdict`);
  }
  const lookup = (dict, key) => {
    let node = dict;
    for (const part of key.split('.')) {
      if (node && typeof node === 'object') node = node[part];
      else return null;
    }
    return typeof node === 'string' ? node : null;
  };

  // ---- JSX walk
  const tagOf = (node) => {
    const n = ts.isJsxElement(node) ? node.openingElement.tagName
      : ts.isJsxSelfClosingElement(node) ? node.tagName : null;
    return n ? n.getText(node.getSourceFile()) : null;
  };
  const attrOf = (node, name) => {
    const open = ts.isJsxElement(node) ? node.openingElement : node;
    for (const a of open.attributes ? open.attributes.properties : []) {
      if (ts.isJsxAttribute(a) && a.name.getText(node.getSourceFile()) === name) return a;
    }
    return null;
  };
  // t('k') → a key; a literal → itself; anything else → an opaque marker that
  // forces REVIEW rather than a made-up comparison.
  const candidates = (node, sf) => {
    if (!node) return [];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [{ kind: 'lit', value: node.text }];
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return candidates(node.expression, sf);
    if (ts.isConditionalExpression(node)) return [...candidates(node.whenTrue, sf), ...candidates(node.whenFalse, sf)];
    if (ts.isBinaryExpression(node)) return [...candidates(node.left, sf), ...candidates(node.right, sf)];
    if (ts.isCallExpression(node)) {
      const fn = node.expression.getText(sf);
      if (fn === 't' && node.arguments.length && ts.isStringLiteral(node.arguments[0])) {
        return [{ kind: 'key', value: node.arguments[0].text }];
      }
      return [{ kind: 'dyn', value: node.getText(sf) }];
    }
    if (ts.isTemplateExpression(node)) {
      const segs = [{ kind: 'lit', value: node.head.text }];
      for (const span of node.templateSpans) {
        segs.push({ kind: 'expr', sub: candidates(span.expression, sf) });
        segs.push({ kind: 'lit', value: span.literal.text });
      }
      return [{ kind: 'tpl', segs }];
    }
    return [{ kind: 'dyn', value: node.getText(sf) }];
  };
  const textContent = (el, sf) => {
    const out = [];
    for (const child of (ts.isJsxElement(el) ? el.children : [])) {
      if (ts.isJsxText(child)) {
        const v = child.text.trim();
        if (v) out.push({ kind: 'lit', value: v });
      } else if (ts.isJsxExpression(child)) {
        out.push(...candidates(child.expression, sf));
      } else if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
        const tag = tagOf(child);
        if (VC_PRESSABLE_TAGS.has(tag)) continue;
        if (VC_TEXTISH_TAGS.has(tag)) out.push(...textContent(child, sf));
      }
    }
    return out;
  };
  // Visible text = <Text> descendants, EXCLUDING nested interactive subtrees.
  // That exclusion is load-bearing: without it every sheet backdrop inherits its
  // sheet's entire text and the rule reports nonsense.
  const visibleText = (node, sf) => {
    const out = [];
    for (const child of (ts.isJsxElement(node) ? node.children : [])) {
      if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
        const tag = tagOf(child);
        if (VC_PRESSABLE_TAGS.has(tag)) continue;
        if (VC_TEXTISH_TAGS.has(tag)) { out.push(...textContent(child, sf)); continue; }
        out.push(...visibleText(child, sf));
      } else if (ts.isJsxExpression(child)) {
        const visit = (n) => {
          if (!n) return;
          if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
            const tag = tagOf(n);
            if (VC_PRESSABLE_TAGS.has(tag)) return;
            if (VC_TEXTISH_TAGS.has(tag)) { out.push(...textContent(n, sf)); return; }
            out.push(...visibleText(n, sf));
            return;
          }
          ts.forEachChild(n, visit);
        };
        visit(child.expression);
      }
    }
    return out;
  };

  const markers = new Map();
  const markerFor = (src) => {
    const k = String(src).replace(/\s+/g, '');
    if (!markers.has(k)) markers.set(k, `qq${markers.size}qq`);
    return markers.get(k);
  };
  const resolve = (cand, dict) => {
    if (!cand) return null;
    if (cand.kind === 'lit') return cand.value;
    if (cand.kind === 'key') {
      const v = lookup(dict, cand.value);
      return v == null ? ` ${markerFor('KEYMISSING:' + cand.value)} ` : v;
    }
    if (cand.kind === 'dyn') return ` ${markerFor(cand.value)} `;
    if (cand.kind === 'tpl') {
      let out = '';
      for (const seg of cand.segs) {
        if (seg.kind === 'lit') out += seg.value;
        else {
          const sub = seg.sub && seg.sub.length === 1 ? seg.sub[0] : null;
          out += sub ? resolve(sub, dict) : ` ${markerFor('expr')} `;
        }
      }
      return out;
    }
    return null;
  };
  const hasMarker = (s) => /qq\d+qq/.test(s);

  const files = srcSourceFiles().filter((f) => f.endsWith('.tsx'));
  if (!files.length) return skip(id, 'No src/**/*.tsx files');

  const mismatches = [];
  let reviews = 0;
  let checked = 0;

  for (const file of files) {
    const src = readText(file);
    if (!src) continue;
    // Cheap pre-filter — building a TS SourceFile for every .tsx roughly doubles
    // the linter's runtime, and a file with no accessibilityLabel anywhere in it
    // can never produce a finding.
    if (!src.includes('accessibilityLabel')) continue;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = tagOf(node);
        const labelAttr = attrOf(node, 'accessibilityLabel');
        if (labelAttr && (VC_PRESSABLE_TAGS.has(tag) || attrOf(node, 'onPress'))) {
          const labels = candidates(labelAttr.initializer, sf);
          const texts = ts.isJsxElement(node) ? visibleText(node, sf) : [];
          if (texts.length) {
            checked++;
            const pairs = labels.length > 1 && labels.length === texts.length
              ? labels.map((l, i) => [l, texts[i]])
              : labels.map((l) => [l, texts[0]]);
            const bad = [];
            let sawReview = false;
            for (const [L, T] of pairs) {
              for (const [loc, dict] of Object.entries(dicts)) {
                const lv = resolve(L, dict);
                const tv = resolve(T, dict);
                if (lv == null || tv == null) { sawReview = true; continue; }
                const nl = normSpoken(lv);
                const nt = normSpoken(tv);
                if (!nt) continue;
                if (nl.startsWith(nt)) continue;
                if (hasMarker(nl) || hasMarker(nt)) { sawReview = true; continue; }
                bad.push(`${loc}: visible "${tv}" → label "${lv}"`);
              }
            }
            if (bad.length) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
              mismatches.push(`${relative(appDir, file)}:${line} <${tag}> — ${bad.join('; ')}`);
            } else if (sawReview) reviews++;
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  const locales = Object.keys(dicts).join(', ');
  const reviewNote = reviews
    ? `${reviews} control(s) have runtime-composed visible text and cannot be resolved statically — reported, never failed`
    : null;

  if (mismatches.length) {
    const enforce = baseline['a11y/enforce'] === true;
    const msg = `An accessibility label does not begin with the control's visible text, so Voice Control cannot activate it by name (canon § Accessibility). Fix the LABEL, not the visible text — it must start with what the user reads. Checked locales: ${locales}.`;
    const detail = reviewNote ? [...mismatches, reviewNote] : mismatches;
    return enforce ? fail(id, msg, detail) : warn(id, msg, detail);
  }
  return pass(
    id,
    `All ${checked} labelled control(s) with visible text are speakable in every locale (${locales})`,
    reviewNote ? [reviewNote] : undefined,
  );
};

/**
 * Pure core (self-tested). Given a list of
 * `{ component, label, line, tag }` call sites, returns the accessible names
 * that more than one control in the SAME component answers to.
 *
 * Voice Control activates by name, so two controls sharing one is a coin flip
 * for the user. tend's person picker shipped two buttons both named "Cancel" —
 * the header X that throws the picker away and the little X that empties the
 * search box, both reusing one string — so saying "Cancel" did either
 * (tend-20260819-1). The fix was giving the clear control its own string, and
 * this is the guard that generalizes it.
 *
 * Grouping is per COMPONENT, not per file: a Dialogs.tsx holding six dialogs
 * that each have their own Cancel is correct — only one is ever on screen —
 * and a per-file check would report all six and be switched off within a week.
 */
function detectDuplicateAccessibleNames(sites) {
  const byComponent = new Map();
  for (const s of sites) {
    // A label can contain any separator we might pick, so key on a shape that
    // cannot collide and never has to be split back apart.
    const key = JSON.stringify([s.component, s.label]);
    if (!byComponent.has(key)) byComponent.set(key, []);
    byComponent.get(key).push(s);
  }
  const dups = [];
  for (const [key, group] of byComponent) {
    if (group.length < 2) continue;
    const [component, label] = JSON.parse(key);
    dups.push({
      component,
      label,
      lines: group.map((g) => g.line),
      tags: group.map((g) => g.tag),
    });
  }
  return dups;
}

// Only STATIC labels are compared — a string literal, or a t('key') reference.
// Two controls given the same key is the shape the real defect had, and it is
// the one shape we can be certain about without resolving six dictionaries.
// A composed label (`${person.name}, remove`) is skipped rather than guessed:
// list rows legitimately share a template and differ at runtime, so treating
// those as duplicates would report every list in the fleet.
const staticLabelForm = (ts, node, sf) => {
  if (!node) return null;
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) {
    return staticLabelForm(ts, node.expression, sf);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return `"${node.text}"`;
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(sf) === 't' &&
    node.arguments.length &&
    ts.isStringLiteral(node.arguments[0])
  ) {
    return `t('${node.arguments[0].text}')`;
  }
  return null;
};

const ruleDistinctAccessibleName = () => {
  const id = 'a11y/distinct-accessible-name';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);

  let ts;
  try {
    ts = createRequire(join(appDir, 'package.json'))('typescript');
  } catch {
    return skip(id, 'typescript is not resolvable from this app — cannot parse JSX (run npm install)');
  }

  const files = srcSourceFiles().filter((f) => f.endsWith('.tsx'));
  if (!files.length) return skip(id, 'No src/**/*.tsx files');

  const findings = [];
  let checked = 0;

  for (const file of files) {
    const src = readText(file);
    if (!src || !src.includes('accessibilityLabel')) continue;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const sites = [];

    // Scope is the nearest NAMED function, whatever it is called. The obvious
    // rule — "a name starting with a capital, the React convention" — is wrong
    // here: the shell's Dialogs.tsx renders its three dialogs from the hooks
    // useActionMenu / usePrompt / useConfirm, so a capitals-only test dropped
    // all of them to module scope and reported one five-way Cancel collision in
    // every app in the fleet. Any named function that renders is a rendering
    // unit, and grouping by it is what keeps a multi-dialog file honest.
    const visit = (node, component) => {
      let scope = component;
      const declName =
        (ts.isFunctionDeclaration(node) && node.name?.getText(sf)) ||
        (ts.isVariableDeclaration(node) &&
          node.initializer &&
          (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) &&
          node.name.getText(sf)) ||
        null;
      if (declName) scope = declName;

      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const open = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = open.tagName.getText(sf);
        let labelAttr = null;
        let interactive = VC_PRESSABLE_TAGS.has(tag);
        for (const a of open.attributes.properties) {
          if (!ts.isJsxAttribute(a)) continue;
          const name = a.name.getText(sf);
          if (name === 'accessibilityLabel') labelAttr = a;
          if (name === 'onPress') interactive = true;
        }
        if (labelAttr && interactive) {
          const label = staticLabelForm(ts, labelAttr.initializer, sf);
          if (label) {
            checked++;
            sites.push({
              component: scope,
              label,
              line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
              tag,
            });
          }
        }
      }
      ts.forEachChild(node, (child) => visit(child, scope));
    };
    visit(sf, '(module)');

    for (const d of detectDuplicateAccessibleNames(sites)) {
      findings.push(
        `${relative(appDir, file)}: ${d.component} has ${d.lines.length} controls all named ${d.label} ` +
        `(<${d.tags.join('>, <')}> at lines ${d.lines.join(', ')})`
      );
    }
  }

  if (findings.length) {
    const enforce = baseline['a11y/enforce'] === true;
    const msg =
      'Two controls in one component answer to the same accessible name, so Voice Control cannot tell them apart (canon § Accessibility). Give the secondary control its own string.';
    return enforce ? fail(id, msg, findings) : warn(id, msg, findings);
  }
  return pass(id, `All ${checked} statically-labelled control(s) have a distinct name within their component`);
};

// Early-return guards that gate WHETHER a feature exists, e.g.
//   if (Platform.OS !== 'ios') return            (or === 'ios' / android, symmetric)
//   if (Platform.OS === 'android') { return; }
// These short-circuit logic per platform. A `Platform.OS === 'ios'` used as a
// ternary or to pick a value/style (presentation) is FINE and must NOT match —
// hence we anchor on `if (` immediately followed by the comparison and an
// immediate `return`, never a bare `Platform.OS === 'ios'` expression.
const PLATFORM_GUARD_RE =
  /\bif\s*\(\s*Platform\s*\.\s*OS\s*[=!]==\s*['"](?:ios|android)['"]\s*\)\s*\{?\s*return\b/;

const ruleNoPlatformEarlyReturn = () => {
  if (surface !== 'rn') return skip('parity/no-platform-early-return', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('parity/no-platform-early-return', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    const rel = relative(appDir, f);
    const lines = code.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      // Anchor on the line that actually opens the guard, so the reported line
      // is the `if (...)` itself even when the `return` wraps to the next line.
      if (!/\bif\s*\(\s*Platform\s*\.\s*OS\b/.test(lines[idx])) continue;
      // Join with the next line so a guard whose brace/return wraps still matches.
      const window = `${lines[idx]} ${lines[idx + 1] ?? ''}`;
      if (PLATFORM_GUARD_RE.test(window)) {
        hits.push(`${rel}:${idx + 1}: ${lines[idx].trim()}`);
      }
    }
  }
  if (hits.length) {
    return fail('parity/no-platform-early-return',
      "Platform.OS early-return guard in src/ — gates whether a feature exists, not how it looks (presentation-only Platform.OS branches are fine)", hits);
  }
  return pass('parity/no-platform-early-return', 'No Platform.OS early-return guards in src/');
};

// ---------- rules: RN-specific (eas.json shape) ----------

// Pure core (self-tested): on-disk credential keys in eas.json's
// submit.production block. Credentials live in the EAS vault, never on disk —
// and a stale on-disk key line doesn't just leak-risk, it SHADOWS the vault
// key: eas submit prefers the local path, so a deleted/rotated file silently
// breaks non-interactive submit. Exactly that (a stale
// submit.production.android.serviceAccountKeyPath) stranded grocery-list /
// packing-list / workout-timer on the 2026-07-17 release train (L18). The iOS
// triple has been forbidden since the rule landed; the Android pair is its
// same-class sibling.
export const detectOnDiskSubmitCredentials = (submitProduction) => {
  const issues = [];
  const ios = submitProduction?.ios || {};
  for (const forbidden of ['ascApiKeyPath', 'ascApiKeyId', 'ascApiKeyIssuerId']) {
    if (forbidden in ios) issues.push(`submit.production.ios.${forbidden} present — credentials must live in EAS vault, not on disk`);
  }
  const android = submitProduction?.android || {};
  for (const forbidden of ['serviceAccountKeyPath', 'serviceAccountKeyBase64']) {
    if (forbidden in android) issues.push(`submit.production.android.${forbidden} present — credentials must live in EAS vault, not on disk`);
  }
  return issues;
};

const ruleEasJsonShape = () => {
  if (surface !== 'rn') return skip('rn/eas-json-shape', 'Not an RN app');
  const e = readJson(join(appDir, 'eas.json'));
  if (!e) return fail('rn/eas-json-shape', 'eas.json missing — should match templates/eas.json.template');
  const issues = [];
  if (!e.build?.development) issues.push('build.development missing');
  if (!e.build?.preview) issues.push('build.preview missing');
  if (!e.build?.production) issues.push('build.production missing');
  // The QA capture/device-net pipeline builds the iOS app for the SIMULATOR
  // (capture.mjs extracts the .app from a simulator tarball). Without
  // build.preview.ios.simulator=true, `eas build --local` tries an
  // internal-distribution device build and dies on credential setup in
  // non-interactive mode — a 10-minute failure for a one-line config gap.
  if (e.build?.preview && e.build.preview.ios?.simulator !== true) {
    issues.push('build.preview.ios.simulator must be true (QA captures need a simulator build, else eas demands device credentials)');
  }
  if (!e.submit?.production?.ios?.ascAppId) issues.push('submit.production.ios.ascAppId missing');
  issues.push(...detectOnDiskSubmitCredentials(e.submit?.production));
  if (issues.length) return fail('rn/eas-json-shape', 'eas.json deviates from canonical shape', issues);
  return pass('rn/eas-json-shape', 'eas.json matches canonical shape');
};

// ---------- rules: RN app identity name (Spotlight-safe CFBundleName) ----------

// iOS draws the home-screen icon label from CFBundleDisplayName (Expo sets it
// from expo.name), but Spotlight's "Top Hit" app row — and a few other system
// surfaces — render CFBundleName, which `expo prebuild` defaults to the Xcode
// PRODUCT_NAME: the app name with spaces stripped ("Grocery List" -> the
// product "GroceryList"). So a multi-word app that's correct on the home screen
// still shows up as "GroceryList" in search. The fix is to pin
// ios.infoPlist.CFBundleName to the real, spaced name. Caught by hand on device
// 2026-06-13 (Spotlight showed "GroceryList"/"PackingList"). Single-word names
// have no space to lose, so they pass trivially. (canon § App identity name)
const ruleAppNameSpotlightSafe = () => {
  if (surface !== 'rn') return skip('rn/app-name-spotlight-safe', 'Not an RN app');
  const expo = readJson(join(appDir, 'app.json'))?.expo;
  const name = expo?.name;
  if (!name || typeof name !== 'string') {
    return warn('rn/app-name-spotlight-safe', 'app.json expo.name missing — cannot verify the Spotlight name');
  }
  if (!/\s/.test(name)) {
    return pass('rn/app-name-spotlight-safe', `Single-word name "${name}" — no space for Spotlight to drop`);
  }
  const cfName = expo?.ios?.infoPlist?.CFBundleName;
  if (!cfName) {
    return fail('rn/app-name-spotlight-safe',
      `expo.name "${name}" has a space but ios.infoPlist.CFBundleName is unset — iOS Spotlight shows the space-stripped PRODUCT_NAME. Set "CFBundleName": "${name}".`);
  }
  if (cfName !== name) {
    return fail('rn/app-name-spotlight-safe',
      `ios.infoPlist.CFBundleName "${cfName}" doesn't match expo.name "${name}" — Spotlight renders CFBundleName, so they must agree (set it to "${name}").`);
  }
  return pass('rn/app-name-spotlight-safe', `CFBundleName "${cfName}" matches expo.name — Spotlight-safe`);
};

// ---------- rules: RN interaction safety (no keyboard dead-ends) ----------

// A TextInput that opts out of the default blur-on-submit (blurOnSubmit={false},
// or the newer submitBehavior="submit") keeps the soft keyboard up after the
// return key — deliberately, so a user can rapid-fire entries. The trap: if the
// submit handler early-returns on an empty field, the return key becomes a
// no-op AND the keyboard never dismisses, so the field is stuck with no
// on-keyboard way out (you must navigate away to escape). A real, device-only
// defect — grocery-list's add-item box, caught by hand 2026-06-13. The remedy
// is always an explicit escape on the empty/idle submit — Keyboard.dismiss() /
// .blur(), OR closing the surface the input lives on (onClose() / navigation
// .goBack()), which unmounts the field and takes the keyboard with it. We flag
// any file that persists the keyboard without ANY of these. Fires on both
// platforms equally — this is a UX dead-end, not an iOS quirk.
const KB_PERSIST_RE = /blurOnSubmit\s*=\s*\{\s*false\s*\}|submitBehavior\s*=\s*\{?\s*['"]submit['"]/;
const KB_ESCAPE_RE = /Keyboard\s*\.\s*dismiss\s*\(|\.\s*blur\s*\(|onClose\s*\(|\.\s*goBack\s*\(/;

// Pure core (self-tested): a file is a keyboard trap when it persists the
// keyboard on submit but never gives an escape (dismiss/blur/close/goBack).
const keyboardTrapped = (code) => KB_PERSIST_RE.test(code) && !KB_ESCAPE_RE.test(code);

// PROMOTED WARN→FAIL fleet-wide (Uplevel-3 T3, 2026-07-08). The 2026-06-13
// grocery-list add-item trap is a real, on-device defect class and the whole
// fleet is green here, so this rule now GATES. Per-app escape hatch:
// qa/baseline.json "keyboard/enforce": false keeps it a WARN — reserved for an
// app that is genuinely red and can't be fixed in the same change (the point of
// the promotion is to fix the trap, not opt out of it).
const enforceKeyboard = baseline['keyboard/enforce'] !== false;
const keyboardSev = (id, message, detail) => (enforceKeyboard ? fail : warn)(id, message, detail);

const ruleKeyboardDismissEscape = () => {
  if (surface !== 'rn') return skip('rn/keyboard-dismiss-escape', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('rn/keyboard-dismiss-escape', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    if (keyboardTrapped(stripComments(raw))) {
      hits.push(`${relative(appDir, f)}: persists the keyboard on submit (blurOnSubmit={false} / submitBehavior="submit") but never calls Keyboard.dismiss() / .blur()`);
    }
  }
  if (hits.length) {
    return keyboardSev('rn/keyboard-dismiss-escape',
      'Keyboard can get stuck: a persistent-keyboard TextInput has no empty/idle dismiss escape — submitting an empty field must call Keyboard.dismiss() so the user is never trapped with the keyboard open', hits);
  }
  return pass('rn/keyboard-dismiss-escape', 'No persistent-keyboard inputs without a dismiss escape');
};

// One app, one SQLite handle. The app shell's `src/storage/kv.ts` owns the
// single connection to the app database and memoizes the open promise; a domain
// module that calls SQLite.openDatabaseAsync itself holds a SECOND connection to
// the same file. On the first launch after an install the SQLite directory does
// not exist yet, so both opens race expo-sqlite's directory creation and the
// loser rejects — hydration then fails open and the user sees an empty app.
// Reproduced at ~2 in 15 cold launches on packing-list; the same root cause was
// fixed in grocery-list and tally, and split-expenses still carries it (parked).
// Pure core, so the shape is testable without a repo.
const SQLITE_OPEN_RE = /SQLite\s*\.\s*openDatabase(?:Async|Sync)\s*\(|\bopenDatabase(?:Async|Sync)\s*\(/;
const DB_OWNER_FILES = ['src/storage/kv.ts'];
const isDbOwnerPath = (rel) => DB_OWNER_FILES.includes(rel.replace(/\\/g, '/'));

/**
 * The pure core: which of `files` ({ rel, code }) opens the database while not
 * being the shell's storage layer. Exported shape is a plain function so
 * --self-test can prove the sensor against a known-bad without a repo.
 */
const secondDbConnectionHits = (files) => {
  const hits = [];
  for (const { rel, code } of files) {
    const p = rel.replace(/\\/g, '/');
    if (isDbOwnerPath(p)) continue;
    if (p.includes('__tests__') || /\.test\.[jt]sx?$/.test(p)) continue;
    if (SQLITE_OPEN_RE.test(code)) {
      hits.push(`${p}: opens its own SQLite connection — route through the shell's storage/kv.ts getDb() instead`);
    }
  }
  return hits;
};

const ruleSingleDbConnection = () => {
  const id = 'rn/single-db-connection';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);
  const files = srcSourceFiles();
  if (!files.length) return skip(id, 'No src/ source files');
  // WARN during rollout (codify -> backfill -> shipgate); FAIL once an app sets
  // `"storage/enforce": true` in qa/baseline.json.
  const enforce = baseline['storage/enforce'] === true;
  const hits = secondDbConnectionHits(
    files
      .filter((f) => !ruleSkipsFile(id, relative(appDir, f)))
      .map((f) => ({ rel: relative(appDir, f), code: stripComments(readText(f) || '') })),
  );
  if (hits.length) {
    return (enforce ? fail : warn)(id,
      'A second SQLite connection to the app database races directory creation on the first launch after an install; the losing open rejects and hydration fails open to an empty app. Only src/storage/kv.ts may open the database', hits);
  }
  return pass(id, 'Only the shell storage layer opens the database');
};

// A React Native <Modal> renders in its OWN native view hierarchy, detached
// from the app's root <SafeAreaProvider>. So <SafeAreaView> / useSafeAreaInsets()
// used INSIDE a full-screen Modal read ZERO insets — the modal's chrome slides
// under the status bar (title over the clock, a Done action over the battery)
// and under the home indicator. A real, device-only defect: grocery-list's
// full-screen Add-items sheet, caught by hand 2026-06-21. The remedy is to nest
// a <SafeAreaProvider> (seed it with initialWindowMetrics so there's no 0-inset
// first frame) INSIDE the Modal, so the SafeAreaView beneath it measures real
// insets. We flag any file that presents a presentationStyle="fullScreen" Modal
// AND consumes safe-area insets but nests no provider of its own. A file that
// uses no insets has nothing to misplace; one that already nests a provider is
// correct. Fires on both platforms — statusBarTranslucent makes Android draw
// under the bar too, so the 0-inset overlap is not iOS-only.
const MODAL_FULLSCREEN_RE = /presentationStyle\s*=\s*\{?\s*['"]fullScreen['"]/;
const SAFE_AREA_CONSUMER_RE = /<\s*SafeAreaView|useSafeAreaInsets\s*\(/;
const SAFE_AREA_PROVIDER_RE = /<\s*SafeAreaProvider/;

const ruleModalSafeAreaProvider = () => {
  if (surface !== 'rn') return skip('rn/modal-safe-area-provider', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('rn/modal-safe-area-provider', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    if (!MODAL_FULLSCREEN_RE.test(code)) continue;
    if (!SAFE_AREA_CONSUMER_RE.test(code)) continue; // no insets used → nothing to misplace
    if (!SAFE_AREA_PROVIDER_RE.test(code)) {
      hits.push(`${relative(appDir, f)}: a presentationStyle="fullScreen" <Modal> consumes safe-area insets (<SafeAreaView>/useSafeAreaInsets) but nests no <SafeAreaProvider> — insets read 0 inside a Modal's detached native hierarchy, so the modal's top/bottom chrome overlaps the status bar / home indicator`);
    }
  }
  if (hits.length) {
    return warn('rn/modal-safe-area-provider',
      'Safe area ignored inside a full-screen Modal: a presentationStyle="fullScreen" Modal reads safe-area insets but nests no SafeAreaProvider — wrap the modal content in <SafeAreaProvider initialMetrics={initialWindowMetrics}> so the title/actions clear the notch and home indicator', hits);
  }
  return pass('rn/modal-safe-area-provider', 'No full-screen Modals consuming safe-area without their own provider');
};

// The sibling defect of the rule above, from the other direction. A
// <SafeAreaView> (react-native-safe-area-context) applies its insets as
// PADDING, and padding does not reach an ABSOLUTELY-POSITIONED child — an
// absolute full-cover overlay is laid out against the SafeAreaView's frame, not
// its padding box. So a slide-in pane rendered as a sibling of the screen's
// scroll content draws its own header (back chevron + title) under the status
// bar / Dynamic Island: the user can neither read the title nor tap back. A
// real, device-only defect — tend's "Important dates" + cadence drill-downs,
// caught by hand 2026-07-27; it affected every DrilldownSheet consumer. The
// remedy is for the overlay to apply its OWN insets (useSafeAreaInsets →
// paddingTop/Left/Right), which is what the canonical DrilldownSheet now does.
//
// Low-false-positive by construction: we flag a file only when BOTH hold — it
// declares a FULL-COVER absolute overlay (position:'absolute' with all four
// edges 0 in the same style object, or StyleSheet.absoluteFill/absoluteFillObject)
// AND it renders header-like chrome (ScreenHeader, a *Header component, or
// accessibilityRole="header") — and NONE of the inset signals appear anywhere in
// the file (useSafeAreaInsets / <SafeAreaView> / <SafeAreaProvider>). A scrim,
// badge or backdrop carries no chrome; a screen that already consumes insets has
// nothing misplaced.
const ABSOLUTE_FILL_HELPER_RE = /StyleSheet\s*\.\s*absoluteFill(?:Object)?\b/;
const POSITION_ABSOLUTE_RE = /position\s*:\s*['"]absolute['"]/g;
const HEADER_CHROME_RE = /<\s*[A-Z][A-Za-z]*Header\b|\bScreenHeader\b|accessibilityRole\s*=\s*\{?\s*['"]header['"]/;
const INSET_SIGNAL_RE = /useSafeAreaInsets\s*\(|<\s*SafeAreaView\b|<\s*SafeAreaProvider\b/;
const EDGES_ZERO = ['top', 'right', 'bottom', 'left'];

// Does `code` declare an absolute overlay that COVERS the screen? Either the
// StyleSheet.absoluteFill helpers, or a style object that pins position:'absolute'
// together with all four edges at 0. Comments are expected to be stripped already.
const declaresAbsoluteFullCover = (code) => {
  if (ABSOLUTE_FILL_HELPER_RE.test(code)) return true;
  POSITION_ABSOLUTE_RE.lastIndex = 0;
  let m;
  while ((m = POSITION_ABSOLUTE_RE.exec(code))) {
    // Walk back to the `{` that opens the enclosing object literal, then take
    // that balanced block so sibling styles never bleed in.
    let depth = 0;
    let open = -1;
    for (let i = m.index; i >= 0; i--) {
      const ch = code[i];
      if (ch === '}') depth++;
      else if (ch === '{') { if (depth === 0) { open = i; break; } depth--; }
    }
    if (open < 0) continue;
    const block = matchBalanced(code, open, '{', '}');
    if (!block) continue;
    if (EDGES_ZERO.every((e) => new RegExp(`\\b${e}\\s*:\\s*0\\b`).test(block.inner))) return true;
  }
  return false;
};

// Pure core (self-tested): a file is an unpadded full-cover pane when it declares
// a full-cover absolute overlay AND renders header chrome AND never consumes
// safe-area insets.
const absolutePaneMissesInsets = (code) =>
  declaresAbsoluteFullCover(code) && HEADER_CHROME_RE.test(code) && !INSET_SIGNAL_RE.test(code);

// Rollout tier (codify→backfill→shipgate, like testing/i18n/theme): WARN by
// default, promoted to FAIL per app with `"absolute-pane/enforce": true` in
// qa/baseline.json once the app is backfilled green. The known-bad fixture sets
// that flag unconditionally so prove-gates gets an unambiguous live-or-dead read.
const enforceAbsolutePane = baseline['absolute-pane/enforce'] === true;
const absolutePaneSev = (id, message, detail) => (enforceAbsolutePane ? fail : warn)(id, message, detail);

const ruleAbsolutePaneSafeArea = () => {
  const id = 'rn/absolute-pane-safe-area';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "rn/absolute-pane-safe-area/skip"');
  const files = srcSourceFiles();
  if (!files.length) return skip(id, 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    if (absolutePaneMissesInsets(stripComments(raw))) {
      hits.push(`${rel}: an absolute full-cover overlay renders header chrome but never reads safe-area insets — a parent SafeAreaView pads, and padding never reaches an absolutely-positioned child`);
    }
  }
  if (hits.length) {
    return absolutePaneSev(id,
      'Safe area ignored by an absolute full-screen pane: the overlay covers the whole screen (including the status bar / Dynamic Island) but applies no insets of its own — call useSafeAreaInsets() and pad the pane (paddingTop/Left/Right) so its header clears the notch', hits);
  }
  return pass(id, 'No absolute full-cover panes rendering chrome without their own safe-area insets');
};

// ---------- rules: UX interaction baseline (canon proposal studio-20260702-1) ----------
//
// Seeded 2026-07-02 from Josh's recurring on-device corrections across four apps
// (tend, packing-list, grocery-list, workout-timer) — the defect class he named
// "bugs only I am able to catch by manually testing the app on my phone." The
// three mechanically-checkable rules of the UX-interaction-baseline proposal land
// here as WARN (codify→backfill→shipgate, like the testing/i18n/theme tiers); the
// non-mechanical rules of that proposal ride qa/review-rubric.md.
//
// Built FALSE-POSITIVES-FIRST (these run on every app forever): each strips
// comments (stripComments, like the parity rules) so prose/doc mentions never
// match, keys on real JSX/usage rather than a name in text, and honours a
// documented per-app escape in qa/baseline.json — set `"<rule-id>/skip": true`
// to disable the rule for a legitimate deliberate design, or an array of path
// fragments (`["FooScreen.tsx"]`) to exempt specific files — so an exception is
// recorded once instead of the rule nagging forever.
const ruleSkipsAll = (id) => baseline[`${id}/skip`] === true;
const ruleSkipsFile = (id, relPath) => {
  const s = baseline[`${id}/skip`];
  return Array.isArray(s) && s.some((frag) => relPath.replace(/\\/g, '/').includes(frag));
};

// Return {inner, end} for the balanced (…) whose opening bracket is at `open`, or
// null if unbalanced. Comments are already stripped; string literals are kept, so
// a stray bracket inside a string could skew the count — acceptable for these
// WARN heuristics (effect-arg strings almost never carry an unbalanced paren).
const matchBalanced = (code, open, oc = '(', cc = ')') => {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (ch === oc) depth++;
    else if (ch === cc) { depth--; if (depth === 0) return { inner: code.slice(open + 1, i), end: i }; }
  }
  return null;
};

// rn/entry-screen-autofocus — a screen whose PRIMARY interaction is text entry
// should raise the keyboard on mount so the user can just start typing, with an
// explicit .focus() fallback (Android autoFocus can no-op after a navigation
// transition). Flagged conservatively to spare the many screens that merely
// CONTAIN an input: only a file under src/screens/ whose basename reads as a
// create/new/add/edit/compose surface (verb + a following PascalCase word, so
// "AddExpense" matches but "AddressScreen" does not) AND that renders a
// <TextInput> AND has neither an autoFocus prop (that isn't ={false}) nor any
// .focus() call. Recurred: tend new-person 2026-06-29, packing-list trip-info
// 2026-05-23. (canon studio-20260702-1)
const ENTRY_SCREEN_NAME_RE = /(?:^|\/)(?:New|Add|Create|Edit|Compose)[A-Z][A-Za-z]*\.(?:jsx?|tsx?)$/;
const TEXTINPUT_JSX_RE = /<\s*TextInput\b/;
const AUTOFOCUS_RE = /\bautoFocus\b(?!\s*=\s*\{?\s*false)/;
const FOCUS_CALL_RE = /\.\s*focus\s*\(/;

const ruleEntryScreenAutofocus = () => {
  const id = 'rn/entry-screen-autofocus';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "rn/entry-screen-autofocus/skip"');
  const files = srcSourceFiles();
  if (!files.length) return skip(id, 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    const relSrc = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    if (!relSrc.startsWith('screens/')) continue;         // screens only
    if (!ENTRY_SCREEN_NAME_RE.test('/' + relSrc)) continue; // entry-primary by name
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    if (!TEXTINPUT_JSX_RE.test(code)) continue;           // must render an input
    if (AUTOFOCUS_RE.test(code) || FOCUS_CALL_RE.test(code)) continue; // already focuses
    hits.push(`${rel}: entry screen renders <TextInput> but never autoFocuses or calls .focus() — raise the keyboard on mount (autoFocus + a .focus() fallback for Android)`);
  }
  if (hits.length) {
    return warn(id,
      'Entry screen does not focus its field on mount — a create/edit screen whose primary action is text entry should auto-focus its first input (autoFocus, with an explicit .focus() fallback) so the keyboard is up and ready', hits);
  }
  return pass(id, 'Entry screens focus their first field on mount');
};

// rn/create-on-mount — draft-first creation: a store create/insert must fire from
// an explicit user Save handler, never from a mount/navigation effect. The
// anti-pattern (tend's blank person, 2026-06-29) writes a record the instant a
// "new X" screen mounts, so backing out leaves an empty ghost. We look INSIDE
// mount effects only — useEffect(…, []) with EMPTY deps, or useFocusEffect(…) —
// for a creation call (create/insert/add/save<Noun>(…), or a .create( / .insert(
// store method), excluding the framework factory functions that legitimately run
// on mount (createRef/createContext/createNativeStackNavigator/addListener/…). A
// non-empty / dynamic deps array is treated as not-mount (conservative: no flag).
// WARN — a real save-on-mount is rare, so a hit is worth a human look, and a
// deliberate case is recorded via the baseline skip. (canon studio-20260702-1)
const CREATE_CALL_RE = /\b(?:create|insert|add|save)[A-Z]\w*\s*\(|\.\s*(?:create|insert)\s*\(/;
const CREATE_DENYLIST = /\b(?:createRef|createContext|createElement|createNativeStackNavigator|createStackNavigator|createBottomTabNavigator|createMaterialTopTabNavigator|createDrawerNavigator|createAnimatedComponent|createSelector|createStore|createNavigationContainerRef|createURL|addListener|addEventListener)\b/g;

const ruleCreateOnMount = () => {
  const id = 'rn/create-on-mount';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "rn/create-on-mount/skip"');
  const files = srcSourceFiles();
  if (!files.length) return skip(id, 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    let flagged = false;
    for (const kind of ['useEffect', 'useFocusEffect']) {
      if (flagged) break;
      const re = new RegExp(`\\b${kind}\\s*\\(`, 'g');
      let m;
      while ((m = re.exec(code)) !== null) {
        const open = code.indexOf('(', m.index);
        if (open < 0) break;
        const bal = matchBalanced(code, open);
        if (!bal) continue;
        const args = bal.inner;
        let body = args;
        if (kind === 'useEffect') {
          // deps = the trailing top-level [...]; only an EMPTY [] is a mount effect.
          const depsMatch = args.match(/,\s*(\[[^\]]*\])\s*$/);
          if (!depsMatch) continue;                            // no clear deps arg → skip
          if (depsMatch[1].replace(/\s/g, '') !== '[]') continue; // has deps → not mount-only
          body = args.slice(0, depsMatch.index);
        }
        if (!CREATE_CALL_RE.test(body)) continue;
        // If the only creation-like token is a denylisted factory, don't flag.
        const stripped = body.replace(CREATE_DENYLIST, '');
        if (!CREATE_CALL_RE.test(stripped)) continue;
        const line = code.slice(0, open).split(/\r?\n/).length;
        hits.push(`${rel}:${line}: ${kind}(${kind === 'useEffect' ? '…, []' : '…'}) fires a create/insert call on ${kind === 'useEffect' ? 'mount' : 'navigation focus'} — write the record from an explicit Save handler, not a mount effect (draft-first)`);
        flagged = true;
        break;
      }
    }
  }
  if (hits.length) {
    return warn(id,
      'Record created on mount/navigation, not on Save — a create/insert call fires from a useEffect(…, []) / useFocusEffect rather than a user Save action; backing out then leaves a blank record (the draft-first violation that persisted tend\'s blank person). Move the write to the Save handler', hits);
  }
  return pass(id, 'No store create/insert calls fired from a mount or navigation effect');
};

// rn/scrollform-keyboard-avoidance — a scrollable form (a <ScrollView> holding
// 2+ <TextInput>s) must keep the focused field above the keyboard: a
// KeyboardAvoidingView ancestor (or a KeyboardAware* scroll view), plus a way to
// dismiss the keyboard (keyboardDismissMode / keyboardShouldPersistTaps).
// Without it the lower fields sit under the keyboard with no way out. Recurred:
// tend HTC form 2026-06-27, grocery-list add-box 2026-06-13 (the § Interaction
// safety seed). Flagged per-file (the common co-located form component); a form
// split across files, or one that avoids the keyboard by another means, records
// the exception via the baseline skip. WARN. (canon studio-20260702-1)
const SCROLLVIEW_RE = /<\s*ScrollView\b/;
const KB_AWARE_SCROLL_RE = /<\s*KeyboardAware(?:ScrollView|FlatList|SectionList)\b|<\s*KeyboardAvoidingView\b/;
const KB_HANDLING_RE = /keyboardDismissMode\s*=|keyboardShouldPersistTaps\s*=/;

const ruleScrollformKeyboardAvoidance = () => {
  const id = 'rn/scrollform-keyboard-avoidance';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "rn/scrollform-keyboard-avoidance/skip"');
  const files = srcSourceFiles();
  if (!files.length) return skip(id, 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    if (!SCROLLVIEW_RE.test(code)) continue;
    const inputs = (code.match(/<\s*TextInput\b/g) || []).length;
    if (inputs < 2) continue;                        // a single input rarely gets clipped
    if (KB_AWARE_SCROLL_RE.test(code)) continue;     // KeyboardAvoidingView / KeyboardAware* present
    if (KB_HANDLING_RE.test(code)) continue;         // dismiss / persist-taps handling present
    hits.push(`${rel}: <ScrollView> with ${inputs} <TextInput>s but no KeyboardAvoidingView / KeyboardAware* scroll and no keyboardDismissMode / keyboardShouldPersistTaps — lower fields can sit under the keyboard`);
  }
  if (hits.length) {
    return warn(id,
      'Scrollable form has no keyboard avoidance — a <ScrollView> with 2+ TextInputs needs a KeyboardAvoidingView (or a KeyboardAware* scroll view) so the focused field stays visible, plus keyboardDismissMode / keyboardShouldPersistTaps for a tap-out. Extends § Interaction safety (rn/keyboard-dismiss-escape)', hits);
  }
  return pass(id, 'Scrollable multi-input forms handle keyboard avoidance');
};

// The cold-start splash renders the "josh approved" wordmark with a NEGATIVE
// letterSpacing (tracking.mark ≈ -0.5) inside a TRANSFORMED, animated layer
// (scale/translateY intro). Negative letterSpacing narrows iOS's measured text
// frame to just inside where the final glyph ("d" of "approved") paints; a
// transform then composites that text into a bounds-clipped layer, so the "d"
// gets cut on some devices/SDKs (sub-pixel rounding, the live animation scale,
// the wider system-fallback font). The permanent fix is trailing horizontal room
// on the wordmark Text (paddingRight / paddingHorizontal / paddingEnd) so the
// glyph's ink can never reach the layer's clip boundary. This guards against the
// fix being stripped out and the recurring "the d is cut off" bug reopening.
// FAIL, not WARN: the canonical AnimatedSplash already carries the pad, so any
// app missing it is genuinely regressed (re-sync via `sync.mjs splash`).
const ruleSplashWordmarkClip = () => {
  if (surface !== 'rn') return skip('rn/splash-wordmark-clip', 'Not an RN app');
  const f = join(appDir, 'src', 'components', 'AnimatedSplash.tsx');
  if (!exists(f)) return skip('rn/splash-wordmark-clip', 'No AnimatedSplash.tsx');
  const code = stripComments(readText(f) || '');
  if (!/letterSpacing/.test(code)) {
    // No tracking on the wordmark → no negative-letterSpacing clip to guard.
    return pass('rn/splash-wordmark-clip', 'Splash wordmark uses no letterSpacing');
  }
  if (/padding(?:Right|Horizontal|End)\b/.test(code)) {
    return pass('rn/splash-wordmark-clip', 'Splash wordmark has trailing room (no last-glyph clip)');
  }
  return fail('rn/splash-wordmark-clip',
    'Splash wordmark can clip its last glyph: AnimatedSplash.tsx sets letterSpacing on the transformed/animated wordmark but gives the Text no trailing horizontal room — the "d" of "approved" gets cut on some devices/SDKs. Add paddingRight (see WORDMARK_TRAILING_PAD) and re-sync: `node josh-approved-factory/scripts/sync.mjs splash ' + (relative(process.cwd(), appDir) || '<app>') + '`',
    [`${relative(appDir, f)}: letterSpacing present, no paddingRight/paddingHorizontal/paddingEnd on the wordmark Text`]);
};

// The tip jar (expo-iap) is the only surface in the fleet that reaches for
// Google Play Billing, so it's the only thing that can misbehave on a
// de-Googled / no-GMS Android (the Aurora field report, 2026-07-01). The
// canonical fix (templates/tip-jar/) degrades without GMS: tipJar.ts remembers,
// per launch, that no billing store answered (a session `storeReachable` flag
// exported as `isStoreKnownUnavailable()`), and TipJarSheet.tsx mounts the IAP
// hook (useTipJar → initConnection) ONLY while the sheet is visible AND the
// store isn't already known-unavailable — so the native "Google Play Store is
// missing" log is emitted at most once and re-opens are an instant, calm
// "unavailable" instead of a spinner. This rule guards against an app carrying
// a tip jar that regressed to (or predates) that fix: it fires when tipJar.ts
// exists but omits `isStoreKnownUnavailable`, or when TipJarSheet.tsx never
// gates its hook on it. WARN (not FAIL) — the remedy is a mechanical re-sync,
// and an app with no tip jar simply skips. Fix: `sync.mjs tip-jar <app>`.
const TIPJAR_GUARD_EXPORT_RE = /isStoreKnownUnavailable/;
const ruleTipJarNoGmsGuard = () => {
  if (surface !== 'rn') return skip('rn/tip-jar-nogms-guard', 'Not an RN app');
  const hook = join(appDir, 'src', 'lib', 'tipJar.ts');
  if (!exists(hook)) return skip('rn/tip-jar-nogms-guard', 'No tip jar (src/lib/tipJar.ts absent)');
  const hits = [];
  const hookCode = stripComments(readText(hook) || '');
  if (!TIPJAR_GUARD_EXPORT_RE.test(hookCode)) {
    hits.push(`${relative(appDir, hook)}: no isStoreKnownUnavailable session guard — the pre-fix tip jar re-opens a Play Billing connection on every visit (loud "Google Play Store is missing" log) and can spin on a no-GMS device`);
  }
  const sheet = join(appDir, 'src', 'components', 'TipJarSheet.tsx');
  if (exists(sheet)) {
    const sheetCode = stripComments(readText(sheet) || '');
    if (!TIPJAR_GUARD_EXPORT_RE.test(sheetCode)) {
      hits.push(`${relative(appDir, sheet)}: mounts useTipJar without gating on isStoreKnownUnavailable() — the IAP hook (initConnection) fires on a de-Googled device on every open`);
    }
  }
  if (hits.length) {
    return warn('rn/tip-jar-nogms-guard',
      'Tip jar not de-Googled-safe: the expo-iap tip jar is missing the no-GMS degradation guard (isStoreKnownUnavailable), so on an Android without Google Play Services it re-connects Billing every open (loud log, slow spinner) instead of degrading calmly. Re-sync: `node josh-approved-factory/scripts/sync.mjs tip-jar ' + (relative(process.cwd(), appDir) || '<app>') + '`',
      hits);
  }
  return pass('rn/tip-jar-nogms-guard', 'Tip jar degrades gracefully without Google Play Services');
};

// Pure core (self-tested): find require() calls whose argument is NOT a static
// string literal. Metro's bundler resolves require targets at BUILD time by
// static analysis, so require(<expression>) — a variable, a member/call, a
// concatenation, or an interpolated template — silently never bundles the target;
// the asset/module is simply absent at runtime with no error. A plain string
// literal or a static (non-interpolated) template literal is fine. Comments are
// stripped by the caller so a doc-comment mentioning `require(variable)` (the
// feedback modules document exactly this trap) never false-positives.
export function detectNonLiteralRequires(code) {
  const src = stripComments(code || '');
  const hits = [];
  const re = /\brequire\s*\(\s*/g;
  // Is the whole argument just this one literal? (next non-ws token is the close paren)
  const soleArg = (rest, closeIdx) => /^\s*\)/.test(rest.slice(closeIdx + 1));
  let m;
  while ((m = re.exec(src))) {
    const rest = src.slice(re.lastIndex);
    const first = rest[0];
    if (first === "'" || first === '"') {
      const end = rest.indexOf(first, 1);
      if (end >= 0 && soleArg(rest, end)) continue; // sole string literal → OK
      // a leading string that is part of a larger expression, e.g. concatenation
    } else if (first === '`') {
      const end = rest.indexOf('`', 1);
      const body = end >= 0 ? rest.slice(1, end) : rest;
      if (end >= 0 && !/\$\{/.test(body) && soleArg(rest, end)) continue; // sole static template → OK
      if (/\$\{/.test(body)) { hits.push('require(`…${…}`) interpolated template — Metro cannot statically resolve it'); continue; }
    } else if (first === ')') {
      continue; // require() with no argument — not this class
    }
    const snippet = rest.slice(0, 48).split(/[\n)]/)[0].trim();
    hits.push(`require(${snippet}) — non-literal argument; Metro will not bundle it (use a string literal or a static import)`);
  }
  return hits;
}

// A require() under Metro MUST take a static string literal. tend's opt-in
// diagnostics log was pulled into the feedback email with a non-literal require(),
// so Metro never bundled it and the attachment was always silently missing
// (tend-20260704-1; fixed by a static import, tend build 9). FAIL: the whole class
// is a silent runtime absence with no error, and the fix is mechanical (a string
// literal or a top-level static import). Test files are excluded — they run under
// jest/node, not Metro, where dynamic require is legitimate.
const ruleNoNonliteralAssetRequire = () => {
  if (surface !== 'rn') return skip('rn/no-nonliteral-require', 'Not an RN app');
  const files = srcSourceFiles();
  if (!files.length) return skip('rn/no-nonliteral-require', 'No src/ source files');
  const hits = [];
  for (const f of files) {
    for (const h of detectNonLiteralRequires(readText(f) || '')) hits.push(`${relative(appDir, f)}: ${h}`);
  }
  if (hits.length) {
    return fail('rn/no-nonliteral-require',
      'Non-literal require() under Metro: require() resolves its target at build time by static analysis, so require(<expression>) silently fails to bundle the asset/module — it is simply absent at runtime with no error. Use a string-literal require or a top-level static import. This is the class behind the missing diagnostics attachment (tend-20260704-1).',
      hits);
  }
  return pass('rn/no-nonliteral-require', 'All require() calls take a static string literal');
};

// ---------- rules: Chrome-extension-specific (manifest.json) ----------

const KNOWN_PERMISSIONS_TIGHT = new Set(['activeTab', 'scripting', 'storage', 'sidePanel', 'offscreen']);
const ruleManifestMv3 = () => {
  if (surface !== 'chrome-extension') return skip('ext/manifest-mv3', 'Not a Chrome extension');
  const m = readJson(join(appDir, 'manifest.json'));
  if (!m) return fail('ext/manifest-mv3', 'manifest.json missing or unreadable');
  if (m.manifest_version !== 3) return fail('ext/manifest-mv3', `manifest_version is ${m.manifest_version}, must be 3`);
  return pass('ext/manifest-mv3', 'manifest.json is MV3');
};

const ruleManifestPermissionsTight = () => {
  if (surface !== 'chrome-extension') return skip('ext/permissions-tight', 'Not a Chrome extension');
  const m = readJson(join(appDir, 'manifest.json'));
  if (!m) return skip('ext/permissions-tight', 'No manifest');
  const perms = m.permissions || [];
  const hostPerms = m.host_permissions || [];
  const issues = [];
  for (const p of perms) {
    if (!KNOWN_PERMISSIONS_TIGHT.has(p)) issues.push(`broad permission: ${p}`);
  }
  if (hostPerms.includes('<all_urls>')) issues.push('host_permissions includes <all_urls>');
  if (issues.length) return warn('ext/permissions-tight', 'Manifest declares broad permissions — confirm each is justified in STORE_LISTING.md', issues);
  return pass('ext/permissions-tight', `Permissions are tight (${perms.join(', ') || 'none'})`);
};

// ---------- rules: testing tiers (Tier 1 logic + Tier 2 flow assertions) ----------
//
// Canon § QA & testing (extends § Store screenshots & QA capture). These three
// are WARN, not FAIL, on purpose: the studio is in the CODIFY phase of the
// rollout (codify -> backfill -> shipgate). Surfacing the gap must not red an
// app's CI before its tests are backfilled. Promote to FAIL at the shipgate
// phase, per-app, via qa/baseline.json grandfathering once green.

// Tier 1 — does the app have a real `npm test`? The trust core (the one module
// where a bug is silent and expensive — split math, merge/tombstone
// reconciliation, interval sequencing) must be unit-tested. First gate: a test
// script that isn't npm's placeholder.
const ruleTestScriptPresent = () => {
  const pkg = readJson(join(appDir, 'package.json'));
  if (!pkg) return skip('test/script-present', 'No package.json');
  const t = pkg.scripts && pkg.scripts.test;
  if (!t || /no test specified/i.test(t)) {
    return testWarn('test/script-present',
      'No real `test` script in package.json — Tier 1 logic tests are required (jest-expo); add `"test": "jest"` and cover the trust core');
  }
  return pass('test/script-present', `test script present ("${t}")`);
};

// Tier 1 — is anything actually tested? At least one *.test/*.spec file (or a
// __tests__ dir) under src/. Deliberately a presence check, not coverage %:
// the bar is "the trust core is covered", which a human/reviewer judges; this
// only catches the all-too-common "test script wired, zero tests written".
const ruleTrustCoreCovered = () => {
  const root = join(appDir, 'src');
  if (!exists(root)) return skip('test/trust-core-covered', 'No src/ directory');
  const files = srcSourceFiles({ includeTests: true }).filter((f) => TEST_FILE_RE.test(f));
  if (!files.length) {
    return testWarn('test/trust-core-covered',
      'No *.test / *.spec / __tests__ files under src/ — the trust core (the module a bug silently corrupts) must have unit tests');
  }
  return pass('test/trust-core-covered', `${files.length} test file(s) under src/`);
};

// Tier 1 — the edge-inset audit runs over this app's own screens. The audit
// (src/qa/edgeInset.ts, synced by `sync.mjs qa`) fails text or an icon within
// 8pt of a card, sheet, row or button edge, but only on the screens a test
// renders: workout-timer's Settings "Sounds" card shipped with "Warm up start"
// flush against the border (2026-10) because nothing rendered it. The proof
// test is canonical; the screen list is app-owned, so this checks that the
// app's audit tests import at least one screen or component to render.
const EDGE_INSET_HELPER = 'src/qa/edgeInset.ts';
const EDGE_INSET_SCREENS_TEST = 'src/qa/__tests__/edgeInset.screens.test.tsx';
const EDGE_INSET_PROOF_RE = /edgeInset\.proof\.test\.tsx$/;

// Pure core (self-tested): the app screens/components an audit test renders —
// its live (uncommented) imports that resolve into src/screens/ or
// src/components/. Empty when the file is not an edge-inset audit test.
export const edgeInsetAuditedModules = (source) => {
  const code = String(source ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = [...code.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  if (!specs.some((s) => /(?:^|\/)edgeInset(?:Audit)?$/.test(s))) return [];
  return specs.filter((s) => /^\.\.?\/(?:\.\.\/)*(?:screens|components)\//.test(s));
};

const ruleEdgeInsetScreens = () => {
  const id = 'test/edge-inset-screens';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (!exists(join(appDir, EDGE_INSET_HELPER))) {
    return testWarn(id, `The edge-inset audit (${EDGE_INSET_HELPER}) is not synced — re-run \`node scripts/sync.mjs qa <app>\`, then list this app's screens in ${EDGE_INSET_SCREENS_TEST}`);
  }
  const tests = srcSourceFiles({ includeTests: true }).filter((f) => TEST_FILE_RE.test(f) && !EDGE_INSET_PROOF_RE.test(f));
  const rendered = new Set();
  for (const f of tests) for (const m of edgeInsetAuditedModules(readText(f))) rendered.add(m);
  if (!rendered.size) {
    return testWarn(id,
      `The edge-inset audit renders none of this app's screens — list Settings and every screen, sheet or pane with cards in ${EDGE_INSET_SCREENS_TEST} (text touching a card edge ships otherwise)`);
  }
  return pass(id, `edge-inset audit renders ${rendered.size} screen/component module(s)`);
};

// ---------- rules: repo-copying tools must not leak into the test run ----------
//
// A tool that COPIES the repo to work on it (Stryker's sandbox today; any future
// equivalent) leaves a full second copy of the app on disk. Two things must be
// true of every such directory or the copy quietly becomes part of the product:
//
//   1. jest must not build its haste map over it. Measured on grocery-list
//      2026-08-11: a crashed mutation run left .stryker-tmp/sandbox-* behind and
//      `npm test` went from 48 real suites to 267 suites / 2061 tests / 78 MB,
//      silently running a STALE copy of the app as extra tests. Worse, the
//      defect-reporter is a jest reporter, so a failure inside the copy files as
//      a real product defect against code that is not even the working tree.
//   2. git must ignore it — via the TRACKED .gitignore, not .git/info/exclude.
//      An exclude entry is local-only, so a fresh clone (the mini, CI, a new Mac)
//      ignores nothing and a crashed sandbox is committable.
//
// Fixed by hand across 8 apps + the sync.mjs qa template (ticket
// jest-ignore-stryker-tmp, 2026-08-17); this is the guard that stops an app
// drifting back or a future repo-copying tool repeating it.
const SANDBOX_COPY_DIRS = [
  { dir: '.stryker-tmp/', jest: '<rootDir>/.stryker-tmp/', gitIgnored: true, why: 'a crashed mutation run leaves a full copy of the app here' },
  { dir: 'qa/known-bad/', jest: '<rootDir>/qa/known-bad/', gitIgnored: false, why: 'deliberately-broken fixtures, scanned only by qa-canonical' },
];

// Pure core (self-tested): which sandbox dirs jest would still walk.
export const missingJestSandboxIgnores = (patterns, dirs = SANDBOX_COPY_DIRS) => {
  const have = new Set(Array.isArray(patterns) ? patterns : []);
  return dirs.filter((d) => !have.has(d.jest));
};

// Pure core (self-tested): does a .gitignore body ignore this directory? Accepts
// the shapes git treats as equivalent for a directory (`x`, `x/`, `/x`, `**/x/`)
// and ignores comments, blanks, and negations (a `!x` line un-ignores it).
export const gitignoreCoversDir = (text, dir) => {
  const norm = (s) => s.replace(/^\*\*\//, '').replace(/^\//, '').replace(/\/$/, '');
  const want = norm(dir);
  let covered = false;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    if (norm(negated ? line.slice(1) : line) !== want) continue;
    covered = !negated; // last matching line wins, as git resolves it
  }
  return covered;
};

const ruleSandboxJestIgnored = () => {
  const id = 'test/sandbox-copies-jest-ignored';
  const pkg = readJson(join(appDir, 'package.json'));
  if (!pkg) return skip(id, 'No package.json');
  if (!pkg.jest) return skip(id, 'No jest config in package.json');
  const missing = missingJestSandboxIgnores(pkg.jest.modulePathIgnorePatterns);
  if (missing.length) {
    return testWarn(id,
      'A repo-copying tool\'s sandbox directory is not in jest.modulePathIgnorePatterns — jest will run a stale COPY of the app as extra suites, and the defect-reporter will file failures inside it as real product defects. Re-run `node scripts/sync.mjs qa <app>`',
      missing.map((d) => `${d.dir} — ${d.why} (add "${d.jest}")`));
  }
  return pass(id, `jest ignores ${SANDBOX_COPY_DIRS.length} sandbox/copy dir(s)`);
};

const ruleSandboxGitignored = () => {
  const id = 'repo/sandbox-copies-gitignored';
  // Only meaningful where the copying tool can actually run. Stryker rides on the
  // app's jest config, so no jest config = no sandbox to ignore (the two Chrome
  // extensions), and warning there would be noise.
  if (!readJson(join(appDir, 'package.json'))?.jest) return skip(id, 'No jest config — no repo-copying tool runs here');
  const want = SANDBOX_COPY_DIRS.filter((d) => d.gitIgnored);
  const tracked = readText(join(appDir, '.gitignore'));
  if (tracked == null) return warn(id, '.gitignore missing at repo root — a repo-copying tool\'s sandbox has nothing stopping it from being committed');
  const missing = want.filter((d) => !gitignoreCoversDir(tracked, d.dir));
  if (!missing.length) return pass(id, `.gitignore covers ${want.length} sandbox/copy dir(s)`);
  // .git/info/exclude may cover it on THIS machine, which is exactly the trap:
  // the exclude file is local-only and does not survive a fresh clone.
  const local = readText(join(appDir, '.git', 'info', 'exclude')) || '';
  const localOnly = missing.filter((d) => gitignoreCoversDir(local, d.dir));
  const nowhere = missing.filter((d) => !localOnly.includes(d));
  const detail = [
    ...localOnly.map((d) => `${d.dir} — ignored only by .git/info/exclude, which is local-only and does not survive a fresh clone`),
    ...nowhere.map((d) => `${d.dir} — not ignored at all (${d.why})`),
  ];
  return warn(id, 'A repo-copying tool\'s sandbox directory is not in the tracked .gitignore, so a crashed run is committable from a fresh clone', detail);
};

// ---------- deps/override-esm-vs-jest ----------
//
// THE PAIRING THAT IS SILENTLY FATAL, and why neither half looks wrong alone
// (ticket dep-uuid-override-breaks-config-plugin-tests, proven both ways on
// home-maintenance 2026-08-25):
//
//   xcode@3.0.1 declares uuid ^7.0.3, so every RN app resolves uuid@7 through
//   expo-sharing -> @expo/config-plugins -> xcode. uuid <11.1.1 is in range for
//   GHSA-w5hq-g745-h8pq, so three apps clear the advisory with a scoped
//   override, "xcode": { "uuid": "^11.1.1" }, and have shipped production builds
//   with it. Perfectly fine — because none of them has a test that loads
//   expo/config-plugins. home-maintenance does (plugins/__tests__ guards the
//   withAndroidLocaleConfig plugin the factory syncs to EVERY app), and with the
//   same override its suite dies at load: uuid@11 ships an exports map whose
//   `browser` condition points at an ESM build, jest-expo resolves that
//   condition, and uuid is not in transformIgnorePatterns.
//
// A suite that fails to LOAD reports 0 failed tests, so the cause reads as "the
// test" rather than a months-old override in a different file. And the drift-guard
// test is exactly the kind of thing that gets ported to the other apps, which
// would red them the same day. So the guard checks the PAIRING, not either half.
const OVERRIDE_ESM_TRAPS = [
  {
    pkg: 'uuid',
    esmFromMajor: 11,
    loaders: ['expo/config-plugins', '@expo/config-plugins'],
    chain: 'expo/config-plugins → xcode → uuid',
    why: 'uuid@11+ ships an exports map whose `browser` condition points at an ESM build; jest-expo resolves that condition, so the suite dies with "SyntaxError: Unexpected token export" at node_modules/uuid/dist/esm-browser/index.js. uuid@7 is CJS-only, which is why an un-overridden repo is green.',
  },
];

/** Lowest major a semver range can resolve to (`^11.1.1` → 11). null if unparseable. */
export const rangeMinMajor = (range) => {
  const m = String(range ?? '').match(/(\d+)\s*\./);
  return m ? Number(m[1]) : null;
};

/** Every version this package is pinned to anywhere in an `overrides` tree (scoped or flat). */
export const overrideVersionsFor = (overrides, pkg, depth = 0) => {
  if (!overrides || typeof overrides !== 'object' || depth > 6) return [];
  const out = [];
  for (const [key, val] of Object.entries(overrides)) {
    if (key === pkg && typeof val === 'string') out.push(val);
    else if (val && typeof val === 'object') out.push(...overrideVersionsFor(val, pkg, depth + 1));
  }
  return out;
};

/**
 * Pure core (self-tested). `testSources` = [{ file, code }] for the repo's test
 * files. Returns one problem per live trap: an override lifting a transitive dep
 * past the major where it starts shipping ESM, a test that drags it into jest,
 * and no transform/mapper escape for it.
 */
export function overrideEsmTrapProblems({ pkg, testSources = [], traps = OVERRIDE_ESM_TRAPS }) {
  if (!pkg) return [];
  const jest = pkg.jest || {};
  const escapes = [
    ...(Array.isArray(jest.transformIgnorePatterns) ? jest.transformIgnorePatterns : []),
    ...Object.keys(jest.moduleNameMapper || {}),
  ].join(' ');
  const problems = [];
  for (const trap of traps) {
    const pinned = overrideVersionsFor(pkg.overrides, trap.pkg)
      .filter((v) => { const maj = rangeMinMajor(v); return maj != null && maj >= trap.esmFromMajor; });
    if (!pinned.length) continue;
    if (escapes.includes(trap.pkg)) continue; // deliberately allowlisted — remedy 2 in the ticket
    const loading = testSources
      .filter(({ code }) => trap.loaders.some((spec) => String(code || '').includes(spec)))
      .map(({ file }) => file);
    if (!loading.length) continue;
    problems.push({ pkg: trap.pkg, version: pinned[0], files: loading, chain: trap.chain, why: trap.why });
  }
  return problems;
}

const ruleOverrideEsmVsJest = () => {
  const id = 'deps/override-esm-vs-jest';
  const pkg = readJson(join(appDir, 'package.json'));
  if (!pkg) return skip(id, 'No package.json');
  if (!pkg.jest) return skip(id, 'No jest config in package.json — nothing loads the chain inside jest here');
  if (!pkg.overrides) return pass(id, 'No dependency overrides — the ESM-in-jest pairing cannot arise');
  if (!gitTrackedFiles) return skip(id, 'Not a git checkout — cannot enumerate test files');

  const testSources = [...gitTrackedFiles]
    .filter((f) => TEST_FILE_RE.test(f))
    .map((f) => ({ file: f, code: readText(join(appDir, f)) || '' }));

  const problems = overrideEsmTrapProblems({ pkg, testSources });
  if (!problems.length) return pass(id, `${Object.keys(pkg.overrides).length} override(s), none of them ESM-fatal to a test in this repo`);
  return fail(id,
    'A dependency override lifts a transitive package to a major that ships ESM, AND a test in this repo loads the chain that requires it — the suite will fail to LOAD, which reports 0 failed tests and reads as the test\'s fault. Remedy: drop the override (and accept the advisory, if it is build-time only), or add the package to jest.transformIgnorePatterns / moduleNameMapper and prove it by running THAT suite, not the whole one.',
    problems.map((p) => `${p.pkg}@${p.version} via ${p.chain} — loaded by ${p.files.join(', ')}. ${p.why}`));
};

// Tier 2 — does the traversal prove a RESULT, not just navigate? A journey that
// only waitFor/tap/screenshot proves the app booted and anchors were tappable,
// never that a flow produced the right outcome. Require >=1 assert/assertNot
// step (the outcome verbs). Only meaningful once the capture pipeline is
// adopted, so skip when there's no journey.json.
const ruleFlowHasAssertions = () => {
  const journeyPath = join(appDir, 'qa', 'journey.json');
  if (!exists(journeyPath)) return skip('flows/has-outcome-assertions', 'No qa/journey.json — capture pipeline not adopted here');
  const journey = readJson(journeyPath);
  if (!journey) return testWarn('flows/has-outcome-assertions', 'qa/journey.json is unreadable JSON');
  const steps = Array.isArray(journey.steps) ? journey.steps : [];
  const assertions = steps.filter((s) => s && (('assert' in s) || ('assertNot' in s))).length;
  if (assertions === 0) {
    return testWarn('flows/has-outcome-assertions',
      'qa/journey.json has no assert/assertNot steps — the flow navigates and screenshots but proves no outcome; add an outcome assertion per core action (add/edit/delete)');
  }
  return pass('flows/has-outcome-assertions', `${assertions} assert/assertNot step(s) in journey`);
};

// Flow-drift — fold the Layer-1 traversal linter (scripts/qa/lint-flows.mjs)
// into the one canonical command, so `node scripts/qa-canonical.mjs` also
// catches a Maestro flow that has drifted from the app's current copy/screens
// BEFORE a 20-minute e2e finds out. Runs the app's own synced linter against
// itself; severities already match this file's PASS/WARN/FAIL/SKIP strings.
const ruleFlowDrift = async ({ appDir }) => {
  const linter = join(appDir, 'scripts', 'qa', 'lint-flows.mjs');
  if (!exists(linter) || !exists(join(appDir, 'qa', 'journey.json'))) {
    return skip('flows/lint', 'No qa/journey.json — traversal pipeline not adopted here');
  }
  try {
    const mod = await import(pathToFileURL(linter).href);
    return mod.lintFlows(appDir);
  } catch (e) {
    return warn('flows/lint', `Flow linter could not run: ${e.message}`);
  }
};

// ---------- rule: action coverage (Uplevel-3 T3) ----------
//
// Tier-2 journeys prove the happy path; they don't prove EVERY user-facing
// action works. scripts/qa/action-coverage.mjs enumerates the app's actions from
// src/** into the tracked registry qa/actions.json, each mapped to a proof
// (tier2-assert | rntl | unit | none). This rule surfaces the gap: WARN when the
// registry is missing or carries any unproven (proof.kind "none") or stale
// entries. Promote per-app to FAIL with `"coverage/enforce": true` in
// qa/baseline.json once the app is backfilled green — same codify→backfill→
// shipgate rollout, and the same enforce plumbing, as the testing/i18n/theme
// tiers (the backfill stages own closing the gaps).
const enforceCoverage = baseline['coverage/enforce'] === true;
const coverageWarn = (id, message, detail) => (enforceCoverage ? fail : warn)(id, message, detail);

const ruleActionsMapped = () => {
  if (surface !== 'rn') return skip('coverage/actions-mapped', 'Not a React Native app');
  const p = join(appDir, 'qa', 'actions.json');
  if (!exists(p)) {
    return coverageWarn('coverage/actions-mapped',
      'No qa/actions.json — run `node scripts/qa/action-coverage.mjs <app>` to map every user-facing action to a proof (Uplevel-3 T3)');
  }
  const reg = readJson(p);
  if (!reg || !Array.isArray(reg.actions)) {
    return coverageWarn('coverage/actions-mapped', 'qa/actions.json is unreadable or has no actions array');
  }
  const actions = reg.actions;
  const unproven = actions.filter((a) => !a.stale && (!a.proof || a.proof.kind === 'none'));
  const stale = actions.filter((a) => a.stale);
  if (unproven.length || stale.length) {
    const detail = [];
    if (unproven.length) detail.push(`${unproven.length} action(s) with no proof: ${unproven.slice(0, 8).map((a) => a.id).join(', ')}${unproven.length > 8 ? ' …' : ''}`);
    if (stale.length) detail.push(`${stale.length} stale entr${stale.length === 1 ? 'y' : 'ies'} (action gone from code): ${stale.slice(0, 8).map((a) => a.id).join(', ')}`);
    return coverageWarn('coverage/actions-mapped',
      `Action coverage incomplete — ${unproven.length} unproven / ${stale.length} stale. Backfill each gap's cheapest proof (unit → rntl → tier2-assert) or remove the stale entry (canon § QA & testing)`,
      detail);
  }
  return pass('coverage/actions-mapped', `All ${actions.length} user-facing action(s) mapped to a proof`);
};

// ---------- rule: translation-readiness (canon § Translations) ----------
//
// Every v1 ships translation-READY: no user-facing copy hardcoded in
// components — it lives in the externalized strings module (src/i18n) and is
// read via t('…'). This rule flags raw JSX text and raw user-facing string
// props in src/screens + src/components. WARN during rollout (same
// codify→backfill→shipgate doctrine as the testing tiers); promote to FAIL
// per-app with `"i18n/enforce": true` in qa/baseline.json once the app is
// externalized clean. New app-shell apps start clean and can enforce.
const enforceI18n = baseline['i18n/enforce'] === true;
const i18nWarn = (id, message, detail) => (enforceI18n ? fail : warn)(id, message, detail);

// Brand-locked components: their only literal is the "josh approved" wordmark,
// a brand proper noun that never translates (canon § voice) — skip by basename.
// Every OTHER canonical component (FundingFooter, ReviewModal,
// ErrorBoundary, Credits, SettingsAbout, AboutRow, ScreenHeader, EmptyState) is
// now fully externalized via t() and IS scanned, so a re-introduced hardcoded
// string in shell chrome is caught — the gap that shipped the untranslated
// footer/modals (fixed 2026-06-14).
const I18N_SKIP_FILES = new Set([
  'Wordmark.tsx', 'AnimatedSplash.tsx',
]);
// Words that are valid bare JSX text but never user copy to translate.
const I18N_TEXT_OK = /^(?:[\s\d.,:;!?%$€£¥+\-/×·•|()[\]]+|[A-Za-z]{1})$/;
// Code-like spans wrongly captured by the >…< scan: a stray `>` from an arrow
// (`=>`), a TS generic, or a comparison, followed later by a JSX `<`, swallows a
// run of source between them. User-facing copy never contains these tokens, so
// reject the match when any appears. (Found 2026-06-11: `(it) => it.done).length;
// return (` flagged as copy.) Also reject a span that starts with a closing
// bracket or ends with an opening one — that's a swallowed JSX ternary fragment
// like `) : onPress ? (`, never copy (found 2026-06-14 on AboutRow).
const I18N_CODE_LIKE = /[;=]|=>|\)\.|\]\(|\b(?:return|const|let|var|function|import|export|null|undefined)\b|^[)\]}]|[([{]$/;

const ruleNoHardcodedStrings = () => {
  if (surface !== 'rn') return skip('i18n/no-hardcoded-strings', 'Not a React Native app');
  if (!exists(join(appDir, 'src', 'i18n'))) {
    return i18nWarn('i18n/no-hardcoded-strings',
      'No src/i18n module — every v1 must be translation-ready (externalized strings via the app-shell i18n module)');
  }
  const files = srcSourceFiles().filter((f) => {
    const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    if (!/\.tsx$/.test(f)) return false;
    // Scan screens + components AND the app shell (src/shell — AppShell and any
    // shell chrome); the shell renders user-facing text too (canon § Translations).
    if (!(rel.startsWith('screens/') || rel.startsWith('components/') || rel.startsWith('shell/'))) return false;
    if (I18N_SKIP_FILES.has(f.split(/[\\/]/).pop())) return false;
    return true;
  });
  const hits = [];
  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    // Type-alias declarations (`type Props = CompositeScreenProps<A, B>;`) are
    // pure type-land — their generic params (`>, Name<`) pattern-match the JSX
    // scan below as fake copy (found 2026-07-08 on the home-maintenance build:
    // `…'Due'>, NativeStackScreenProps<…`). Strip them before scanning.
    const text = stripComments(raw).replace(
      /^[ \t]*(?:export\s+)?type\s+[A-Za-z0-9_]+\s*=[^;]*;/gm,
      ''
    );
    // 1) Raw JSX text content: >copy< (no braces/tags inside). The opening `>`
    //    must close a tag (not be an operator like `=>` / `>=`) and the closing
    //    `<` must open a tag (a tag-name letter or a `/`), never a comparison
    //    like `offset < 0`. Without these guards, a JS arrow/comparison `>`…`<`
    //    span swallows source between two attributes as fake "copy" (found
    //    2026-06-12 on the budget proving run: `offset >= 0}…() => offset < 0`).
    for (const m of text.matchAll(/(?<![=!<>&|+\-*/])>([^<>{}]+)<(?=[A-Za-z/])/g)) {
      const inner = m[1].replace(/\s+/g, ' ').trim();
      if (!inner || I18N_TEXT_OK.test(inner)) continue;
      if (!/[A-Za-z]{2,}/.test(inner)) continue;
      if (I18N_CODE_LIKE.test(inner)) continue; // swallowed source, not copy
      hits.push(`${relative(appDir, f)}: "${inner.slice(0, 40)}"`);
    }
    // 2) Raw user-facing string props.
    for (const m of text.matchAll(/\b(placeholder|accessibilityLabel|accessibilityHint|title)\s*=\s*"([^"]*[A-Za-z]{2,}[^"]*)"/g)) {
      hits.push(`${relative(appDir, f)}: ${m[1]}="${m[2].slice(0, 30)}"`);
    }
  }
  if (hits.length) {
    return i18nWarn('i18n/no-hardcoded-strings',
      `${hits.length} hardcoded user-facing string(s) in screens/components — move to src/i18n/appStrings.ts and read via t()`,
      hits.slice(0, 12));
  }
  return pass('i18n/no-hardcoded-strings', `No hardcoded user-facing strings in ${files.length} screen/component file(s)`);
};

// ---------- rule: dark-mode appearance control (canon § Theming) ----------
//
// Rendering already follows the OS via the canonical useTheme() (light/dark
// palettes in src/theme/colors.ts). This rule guards the USER-FACING control:
// every app renders the canonical <AppearanceToggle/> (System/Light/Dark) in
// Settings and applies the saved choice at the app root via
// useApplyThemePreference() — both shipped by the design-system module so no
// app forks them. WARN during rollout (codify→backfill→shipgate, like the
// testing/i18n tiers); promote per-app to FAIL with `"theme/enforce": true` in
// qa/baseline.json once it's wired green.
const enforceTheme = baseline['theme/enforce'] === true;
const themeWarn = (id, message, detail) => (enforceTheme ? fail : warn)(id, message, detail);

const ruleAppearanceToggle = () => {
  if (surface !== 'rn') return skip('theme/appearance-toggle', 'Not a React Native app');
  // App.tsx (root apply hook in non-shell apps) lives outside src/, so include
  // it explicitly; shell apps carry the hook in src/shell/AppShell.tsx.
  const haystack = [...srcSourceFiles(), join(appDir, 'App.tsx')]
    .map(readText)
    .filter(Boolean)
    .join('\n');
  if (!haystack) return skip('theme/appearance-toggle', 'No source files');
  const hasToggle = /<AppearanceToggle\b/.test(haystack);
  const hasApply = /useApplyThemePreference\s*\(/.test(haystack);
  if (hasToggle && hasApply) {
    return pass('theme/appearance-toggle',
      'Renders <AppearanceToggle/> and applies the saved preference at root (canon § Theming)');
  }
  const missing = [];
  if (!hasToggle) missing.push('no <AppearanceToggle/> rendered — Settings must offer System / Light / Dark');
  if (!hasApply) missing.push('no useApplyThemePreference() at the app root — a saved Light/Dark choice is ignored on launch');
  return themeWarn('theme/appearance-toggle', 'Dark-mode appearance control incomplete (canon § Theming)', missing);
};

// The other half of the appearance control: the NATIVE pin that silently
// overrides it. theme/appearance-toggle above proves the JS chain exists, and
// on workout-timer that chain was perfect — yet picking Dark or System did
// nothing on iPhone for months (defect workout-timer-20260803-1), because
// app.json pinned `userInterfaceStyle: "light"`, which writes
// UIUserInterfaceStyle=Light into Info.plist and forces the app light at the OS
// level. Android happened to escape only because the pin needs expo-system-ui
// to reach it there — i.e. the bug presented as a platform-parity break.
//
// The trap worth pinning: DELETING the key is not a fix. @expo/prebuild-config's
// getUserInterfaceStyle() is `ios.userInterfaceStyle ?? userInterfaceStyle ??
// 'light'`, so an absent value resolves to Light too. An app that ships the
// control must say "automatic" out loud.
export function appearancePinProblems({ hasToggle, root, ios, android }) {
  if (!hasToggle) return [];
  const problems = [];
  const check = (where, value) => {
    if (value === undefined || value === null) return;
    if (value !== 'automatic') problems.push(`app.json ${where} = "${value}" — pins the OS appearance, so the in-app control cannot take effect`);
  };
  check('expo.userInterfaceStyle', root);
  check('expo.ios.userInterfaceStyle', ios);
  check('expo.android.userInterfaceStyle', android);
  // Absent everywhere is the silent version of the same bug (prebuild → Light).
  if (root === undefined && ios === undefined) {
    problems.push('app.json declares no userInterfaceStyle — prebuild resolves an absent value to Light, so iOS ignores the control');
  }
  return problems;
}

const ruleAppearanceNotPinned = () => {
  const id = 'theme/appearance-not-pinned';
  if (surface !== 'rn') return skip(id, 'Not a React Native app');
  const haystack = [...srcSourceFiles(), join(appDir, 'App.tsx')]
    .map(readText)
    .filter(Boolean)
    .join('\n');
  const hasToggle = /<AppearanceToggle\b/.test(haystack);
  if (!hasToggle) return skip(id, 'No in-app appearance control to override');
  const expo = readJson(join(appDir, 'app.json'))?.expo;
  if (!expo) return skip(id, 'app.json unreadable');
  const problems = appearancePinProblems({
    hasToggle,
    root: expo.userInterfaceStyle,
    ios: expo.ios?.userInterfaceStyle,
    android: expo.android?.userInterfaceStyle,
  });
  if (problems.length) {
    return fail(id,
      'The app ships a System/Light/Dark control, but the native config pins the appearance — the setting does nothing (defect workout-timer-20260803-1). Set "userInterfaceStyle": "automatic"; removing the key is NOT equivalent (prebuild defaults it to Light)',
      problems);
  }
  return pass(id, 'Appearance is left to the OS ("automatic"), so the in-app control actually works');
};

// ---------- rule: in-app language control (canon § Translations) ----------
//
// The shell already follows the device locale automatically; this rule guards
// the USER-FACING control: a shell app renders the canonical <LanguageSetting/>
// in Settings (the translation sibling of <AppearanceToggle/>) and applies the
// saved language at root via useApplyLocalePreference() (shipped in AppShell, so
// shell apps get it for free). It only applies to shell apps — a pre-shell app
// has no in-app i18n to switch, so the rule SKIPS when the locale store is
// absent. WARN during rollout (codify→backfill→shipgate, like § Theming);
// promote per-app to FAIL with `"language/enforce": true` in qa/baseline.json.
const enforceLanguage = baseline['language/enforce'] === true;
const languageWarn = (id, message, detail) => (enforceLanguage ? fail : warn)(id, message, detail);

const ruleLanguageControl = () => {
  if (surface !== 'rn') return skip('language/control', 'Not a React Native app');
  if (!exists(join(appDir, 'src/i18n/localePreference.ts')))
    return skip('language/control', 'No shell i18n locale store — pre-shell app, nothing to switch in-app');
  const haystack = [...srcSourceFiles(), join(appDir, 'App.tsx')]
    .map(readText)
    .filter(Boolean)
    .join('\n');
  if (!haystack) return skip('language/control', 'No source files');
  const hasControl = /<LanguageSetting\b/.test(haystack);
  const hasApply = /useApplyLocalePreference\s*\(/.test(haystack);
  if (hasControl && hasApply) {
    return pass('language/control',
      'Renders <LanguageSetting/> and applies the saved language at root (canon § Translations)');
  }
  const missing = [];
  if (!hasControl) missing.push('no <LanguageSetting/> rendered — Settings must offer a Language picker');
  if (!hasApply) missing.push('no useApplyLocalePreference() at the app root (should ride the synced AppShell)');
  return languageWarn('language/control', 'In-app language control incomplete (canon § Translations)', missing);
};

// ---------- rule: locale-independent input matching (canon § Translations) ----------
//
// Canon (studio-20260706-1, applied 2026-07-11): decision logic that classifies,
// matches, dedupes, or sorts USER INPUT must key on stable ids or normalised
// values, never on translated display strings / English-only literals. The
// shipped defect: grocery-list's category matcher compared typed input against
// hardcoded English keyword arrays, so under a non-English in-app language every
// item silently fell to "Other" (fixed 2026-06-14 via KEYWORDS_BY_LOCALE).
// Heuristic: a src module that imports the i18n layer AND matches lowercased
// input against an inline English word table (≥5 lowercase string literals in
// one comma list) WITHOUT naming a locale anywhere is presumed locale-blind.
// Locale-aware matchers pass by construction — a per-locale table or an active-
// locale lookup necessarily carries a `locale`-ish identifier. Only fires in
// apps with in-app language switching (src/i18n/localePreference.ts), where a
// picker flip can actually diverge input language from the table's English.
// WARN (new-check codify phase, like every rule at introduction — NOT riding
// the i18n tier, whose fleet-wide `i18n/enforce` would turn a fresh heuristic
// straight into a CI FAIL); promote once the fleet is proven clean. Canon also
// asks the trust core be tested in one non-default locale — that half lives in
// the test tiers, not here.

// ≥5 consecutive lowercase-English string literals in one comma list — the
// signature of an inline keyword/label table (stable ids are rarely word
// phrases; capitalized display names don't match the [a-z] anchor).
const WORDLIST_RE = /(?:(['"])[a-z][a-z &'-]{1,29}\1\s*,\s*){4,}(['"])[a-z][a-z &'-]{1,29}\2/;
const LOCALE_AWARE_RE = /locale/i; // KEYWORDS_BY_LOCALE, getLocale(), byLocale…
const INPUT_NORMALIZE_RE = /\.trim\s*\(\s*\)|\.toLowerCase\s*\(\s*\)/;
const SUBSTRING_MATCH_RE = /\.(?:includes|startsWith)\s*\(/;

// Pure core. null = not applicable (no word table, or no input matching);
// true = locale-blind matching present; false = matching is locale-aware.
const localeBlindMatching = (code) => {
  if (!WORDLIST_RE.test(code)) return null;
  if (!INPUT_NORMALIZE_RE.test(code) || !SUBSTRING_MATCH_RE.test(code)) return null;
  return !LOCALE_AWARE_RE.test(code);
};

const ruleLocaleIndependentMatching = () => {
  const id = 'i18n/locale-independent-matching';
  if (surface !== 'rn') return skip(id, 'Not a React Native app');
  if (!exists(join(appDir, 'src/i18n/localePreference.ts')))
    return skip(id, 'No in-app language switching — input language cannot diverge from the table');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);
  const I18N_IMPORT_RE = /from\s*['"][^'"]*\/i18n(?:\/[^'"]*)?['"]/;
  const hits = [];
  for (const f of srcSourceFiles()) {
    const rel = relative(appDir, f).replace(/\\/g, '/');
    if (rel.startsWith('src/i18n/')) continue; // the locale layer itself
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    if (!I18N_IMPORT_RE.test(code)) continue; // the ticket's scope: modules on the i18n layer
    if (localeBlindMatching(code) === true) {
      hits.push(`${rel}: matches normalised input against a hardcoded English word table with no locale awareness`);
    }
  }
  if (hits.length) {
    return warn(id,
      'Input classification keyed on hardcoded English literals — misclassifies under a non-English in-app language (canon § Translations: key on stable ids / per-locale tables; see grocery-list KEYWORDS_BY_LOCALE)',
      hits);
  }
  return pass(id, 'No locale-blind input matching in i18n-importing src modules');
};

// ---------- rule: dark-mode contrast pairing (canon § Theming) ----------
//
// The OS-following palettes (src/theme/colors.ts) INVERT in dark mode: every
// surface that is dark in light mode (c.fg, c.inkButton) becomes light in dark
// mode. A button's foreground must therefore be the token that inverts WITH its
// background — the matched pairs are `inkButton`/`inkButtonText` and `fg`/`bg`.
// The trap that shipped a real production defect (packing-list's empty-state CTA
// + FAB invisible in dark, reported by a dark-mode user 2026-06-17): pairing an
// inverting button with `c.fgOnInk`/`c.fgOnAccent`, which are PAPER-coloured in
// BOTH palettes — so on the dark-mode (now light) button the label/icon is
// white-on-white. `c.fgOnInk` has no correct background in the inverting palette
// (its only intended surface, the ink button, flips to light); the correct token
// is always `c.inkButtonText`. `c.fgOnAccent` is legitimate ONLY on the green
// `c.accent` surface (the white check on a "done" box). Two checks:
//   A. `c.fgOnInk` used as a foreground anywhere in src → FAIL (use inkButtonText).
//   B. any single style object pairing a `backgroundColor` + `color` whose WCAG
//      contrast is legible in one palette (>=4.5) but COLLAPSES (<2.0) in the
//      other → FAIL (an inversion mismatch, regardless of the tokens involved).
// Hard FAIL (a defect rule like parity/*), not a rollout WARN: every flagged
// pair is an invisible control, and the whole fleet is backfilled green here.

// Backgrounds that are overlays/scrims, never a surface text sits directly on
// (a sheet always sits between) — excluded from check B to avoid mis-pairing.
const CONTRAST_BG_IGNORE = new Set(['bgScrim']);

const ruleContrastPairing = () => {
  if (surface !== 'rn') return skip('theme/contrast-pairing', 'Not a React Native app');
  const colorsPath = join(appDir, 'src/theme/colors.ts');
  if (!exists(colorsPath)) return skip('theme/contrast-pairing', 'No src/theme/colors.ts to resolve tokens');

  // --- resolve the light/dark palettes from colors.ts (single source of truth) ---
  const colorsSrc = readText(colorsPath) || '';
  const palette = (name) => {
    const m = new RegExp(`const\\s+${name}\\b[^=]*=\\s*\\{`).exec(colorsSrc);
    if (!m) return null;
    let i = colorsSrc.indexOf('{', m.index), depth = 0, end = i;
    for (; end < colorsSrc.length; end++) {
      if (colorsSrc[end] === '{') depth++;
      else if (colorsSrc[end] === '}' && --depth === 0) { end++; break; }
    }
    const map = {};
    for (const pm of colorsSrc.slice(i + 1, end - 1).matchAll(/(\w+)\s*:\s*(?:'([^']*)'|"([^"]*)")/g)) {
      map[pm[1]] = pm[2] ?? pm[3];
    }
    return map;
  };
  const light = palette('light'), dark = palette('dark');
  if (!light || !dark || !light.bg || !dark.bg) {
    return skip('theme/contrast-pairing', 'Could not parse light/dark palettes from colors.ts');
  }
  const toRgb = (str, base) => {
    if (!str) return null;
    str = str.trim();
    let m = str.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
    if (m) {
      let h = m[1]; if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      return [0, 2, 4].map((o) => parseInt(h.substr(o, 2), 16));
    }
    m = str.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
    if (m) {
      const r = +m[1], g = +m[2], b = +m[3], a = m[4] == null ? 1 : +m[4];
      if (a >= 1 || !base) return [r, g, b];
      return [0, 1, 2].map((i) => Math.round(a * [r, g, b][i] + (1 - a) * base[i]));
    }
    return null;
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const resolve = (mode, tok) => toRgb(mode[tok], toRgb(mode.bg));
  // contrast of (bgToken, fgToken) in both palettes → [lightRatio, darkRatio] or null
  const pairRatios = (bgTok, fgTok) => {
    const lb = resolve(light, bgTok), lf = resolve(light, fgTok);
    const db = resolve(dark, bgTok), df = resolve(dark, fgTok);
    if (!lb || !lf || !db || !df) return null;
    return [ratio(lb, lf), ratio(db, df)];
  };
  const collapses = (rs) => rs && Math.min(rs[0], rs[1]) < 2.0 && Math.max(rs[0], rs[1]) >= 4.5;

  const files = srcSourceFiles().filter((f) => f !== colorsPath);
  const failsA = [];
  const failsB = [];

  // brace-matched block that ENCLOSES character index `idx` (the nearest {...})
  const enclosingBlock = (code, idx) => {
    let i = idx, depth = 0;
    for (; i >= 0; i--) { if (code[i] === '}') depth++; else if (code[i] === '{') { if (depth === 0) break; depth--; } }
    if (i < 0) return null;
    let j = i, d = 0;
    for (; j < code.length; j++) { if (code[j] === '{') d++; else if (code[j] === '}' && --d === 0) { j++; break; } }
    return code.slice(i, j);
  };

  for (const f of files) {
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    const rel = relative(appDir, f);
    // Check A — fgOnInk as a foreground (no correct inverting background exists)
    for (const m of code.matchAll(/\bc\.fgOnInk\b/g)) {
      failsA.push(`${rel}:${code.slice(0, m.index).split('\n').length}`);
    }
    // Check B — same style object pairs a background + text colour that collapses
    for (const m of code.matchAll(/\bbackgroundColor\s*:\s*c\.(\w+)/g)) {
      const bgTok = m[1];
      if (CONTRAST_BG_IGNORE.has(bgTok)) continue;
      const block = enclosingBlock(code, m.index);
      if (!block) continue;
      const cm = /(?<![A-Za-z])color\s*:\s*c\.(\w+)/.exec(block); // plain `color:` only
      if (!cm) continue;
      const fgTok = cm[1];
      if (fgTok === 'fgOnInk') continue; // already reported by check A
      const rs = pairRatios(bgTok, fgTok);
      if (collapses(rs)) {
        const line = code.slice(0, m.index).split('\n').length;
        failsB.push(`${rel}:${line}: c.${bgTok} bg + c.${fgTok} text → ${rs[0].toFixed(1)}:1 light / ${rs[1].toFixed(1)}:1 dark (invisible in ${rs[0] < rs[1] ? 'light' : 'dark'})`);
      }
    }
  }

  const detail = [];
  if (failsA.length) detail.push(`c.fgOnInk used as a foreground (${failsA.length}) — paper in both palettes, invisible on the inverted dark-mode button; use c.inkButtonText: ${failsA.slice(0, 10).join(', ')}${failsA.length > 10 ? ' …' : ''}`);
  if (failsB.length) detail.push(...failsB.slice(0, 10));
  if (detail.length) {
    return fail('theme/contrast-pairing',
      'Dark-mode contrast inversion — a button foreground does not invert with its background (canon § Theming)', detail);
  }
  return pass('theme/contrast-pairing', 'No dark-mode contrast-inversion pairs (matched inkButton/inkButtonText + fg/bg)');
};

// ---------- rule: fgSubtle is never a text color (canon § Theming) ----------
//
// `fgSubtle` is deliberately the faintest foreground token (ink-300 light /
// ink-500-ish dark) — legible for decorative uses (a disabled icon, a
// separator dot rendered as a background swatch) but it fails WCAG AA 4.5:1
// as TEXT in both palettes (measured ~2.7:1 light / ~4.0:1 dark against
// paper/ink — see `defects/workout-timer.jsonl` workout-timer-20260721-1 and
// `defects/packing-list.jsonl` packing-list-20260720-3). The token itself
// stays (real decorative uses exist: icon `color={c.fgSubtle}` props,
// `backgroundColor: c.fgSubtle` swatches/dots) — what's banned is `fgSubtle`
// reaching a rendered *text* color, which in this codebase's convention means
// either a StyleSheet object's `color:` property, or the shared `<Text
// color="fgSubtle">` variant prop (tally's themed Text component). Any
// caption/label/footnote that was using fgSubtle for de-emphasis should use
// `fgMuted` instead (passes AA — see src/theme/__tests__/contrast.test.ts).
// Hard FAIL, no rollout window — this is closing a real shipped defect, not
// codifying a new pattern.
const ruleNoFgSubtleAsText = () => {
  const id = 'theme/no-fgSubtle-as-text';
  if (surface !== 'rn') return skip(id, 'Not a React Native app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);
  const STYLE_PROP_RE = /(?<![A-Za-z])color\s*:\s*c\.fgSubtle\b/g;
  const VARIANT_PROP_RE = /\bcolor\s*=\s*(?:\{\s*)?['"]fgSubtle['"]/g;
  // Placeholder text IS text (WCAG 1.4.3, 4.5:1) and an icon that carries meaning
  // or affords a tap IS a UI component (WCAG 1.4.11, 3:1). fgSubtle is 2.68:1
  // light / 3.72:1 dark, so it fails both — and the rule used to see NEITHER
  // shape, which is exactly how seven shared components kept the whole fleet
  // from claiming Sufficient Contrast while every app's own palette was fine
  // (found 2026-08-09). `backgroundColor: c.fgSubtle` swatches/dots and
  // genuinely disabled states stay legitimate and are still not matched.
  const PLACEHOLDER_RE = /placeholderTextColor\s*=\s*\{?\s*c\.fgSubtle\b/g;
  const ICON_COLOR_RE = /(?<![A-Za-z])color\s*=\s*\{\s*c\.fgSubtle\s*\}/g;
  const hits = [];
  for (const f of srcSourceFiles()) {
    const rel = relative(appDir, f).replace(/\\/g, '/');
    if (rel === 'src/theme/colors.ts') continue; // the token DEFINITION, not a usage
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    const lines = code.split('\n');
    for (const re of [STYLE_PROP_RE, VARIANT_PROP_RE, PLACEHOLDER_RE, ICON_COLOR_RE]) {
      for (const m of code.matchAll(re)) {
        const line = code.slice(0, m.index).split('\n').length;
        // WCAG 1.4.11 applies to icons that MEAN something or afford a tap.
        // A purely decorative illustration the app has already hidden from
        // assistive tech (an empty-state glyph) is explicitly out of scope, and
        // fgSubtle is the right token for it — that is the whole reason the
        // token exists. Only that exemption, and only when the code says so
        // itself within the enclosing element.
        const ctx = lines.slice(Math.max(0, line - 4), line + 1).join('\n');
        const decorative = /importantForAccessibility\s*=\s*["']no(?:-hide-descendants)?["']|accessibilityElementsHidden|aria-hidden/.test(ctx);
        if (decorative && re === ICON_COLOR_RE) continue;
        hits.push(`${rel}:${line}`);
      }
    }
  }
  if (hits.length) {
    return fail(id,
      'fgSubtle reaching TEXT, a placeholder, or an icon — 2.68:1 light / 3.72:1 dark fails AA for text (WCAG 1.4.3) and fails 3:1 for a meaningful icon (WCAG 1.4.11). Use fgMuted. `backgroundColor: c.fgSubtle` swatches/dots and genuinely disabled states remain fine and are not matched.',
      hits);
  }
  return pass(id, 'No fgSubtle used as a text color (StyleSheet `color:` or <Text color="fgSubtle">)');
};

// ---------- rule: no price/promo text baked into store screenshots ----------

// Both Apple AND Google Play reject price/promo words baked into a screenshot.
// Apple rejected grocery-list's production build 2026-06-24 for "Free" in the
// slot-1 caption; Play's metadata policy bars the same in screenshot graphics.
// ---------- rule: user-typed content is never clamped to one line (canon § Accessibility) ----------
//
// A Dynamic Type rule. `numberOfLines={1}` on a person's
// name, a list name, a trip name or a user-typed note reads fine at the default
// size and truncates to an ellipsis the moment text scales — so the larger the
// user sets their text, the less of their own content they can read, which is
// precisely backwards. Static chrome (a button label, a settings row title) may
// clamp: it is our copy, at a length we control, and it is not the thing the
// user came to read.
//
// Mechanically: flag `numberOfLines={1}` on a <Text> whose child interpolates a
// value that looks like user content (`.name`, `.title`, `.note`, `.topic`,
// `.label` off a domain object). Deliberately conservative — it cannot see
// through a prop, so it under-reports rather than crying wolf; the review rubric
// carries the rest. WARN during rollout, FAIL once an app sets
// `"a11y/enforce": true` in qa/baseline.json.
const USER_CONTENT_RE = /\{\s*[A-Za-z_$][\w$]*(?:\?\.|\.)(?:name|title|note|notes|topic|label|displayName|personName|itemName|tripName)\b/;

const ruleNoTruncatedUserContent = () => {
  const id = 'a11y/no-truncated-user-content';
  if (surface !== 'rn') return skip(id, 'Not a React Native app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);
  const enforce = baseline['a11y/enforce'] === true;
  const hits = [];
  for (const f of srcSourceFiles()) {
    const rel = relative(appDir, f).replace(/\\/g, '/');
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!/numberOfLines\s*=\s*\{?\s*1\s*\}?/.test(lines[i])) continue;
      // Look at the element's own line and the few after it — the interpolated
      // child usually sits within the same JSX element.
      const window = lines.slice(i, i + 4).join('\n');
      if (USER_CONTENT_RE.test(window)) hits.push(`${rel}:${i + 1}`);
    }
  }
  if (hits.length) {
    const msg = 'User-typed content clamped to one line — it truncates further the larger the user sets their text, so raising the text size shows them LESS of their own content (canon § Accessibility). Allow 2+ lines, or drop numberOfLines, on names/notes/topics. Static chrome may still clamp.';
    return enforce ? fail(id, msg, hits) : warn(id, msg, hits);
  }
  return pass(id, 'No user-typed content clamped to a single line');
};

// ---------- rule: every animated surface honours Reduce Motion (canon § Accessibility) ----------
//
// The fleet already has the right primitive — a canonical `useReducedMotion()`
// in Dialogs.tsx that reads `isReduceMotionEnabled()` AND subscribes to
// `reduceMotionChanged` — and reanimated surfaces use the library hook. The gap
// is React Native's own `<Modal animationType="slide">`: a prop, not a hook, so
// it slides past every guard we have. Seven of them were unguarded across the
// fleet on 2026-08-09 while five apps published a Reduced Motion claim.
// Fix: `animationType={reduceMotion ? 'none' : 'slide'}`.
const ruleReducedMotionGuarded = () => {
  const id = 'a11y/reduced-motion-guarded';
  if (surface !== 'rn') return skip(id, 'Not a React Native app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);
  // A literal animationType is unguarded by construction; an expression
  // (`{reduceMotion ? 'none' : 'slide'}`) is the fixed shape.
  const LITERAL_ANIM_RE = /animationType\s*=\s*["'](?:slide|fade)["']/g;
  const hits = [];
  for (const f of srcSourceFiles()) {
    const rel = relative(appDir, f).replace(/\\/g, '/');
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    for (const m of code.matchAll(LITERAL_ANIM_RE)) {
      const line = code.slice(0, m.index).split('\n').length;
      hits.push(`${rel}:${line}`);
    }
  }
  if (hits.length) {
    return fail(id,
      'Modal animation ignores Reduce Motion — a literal animationType always animates, so the OS setting does nothing here (canon § Accessibility). Use animationType={reduceMotion ? \'none\' : \'slide\'} with the canonical useReducedMotion() from src/components/Dialogs.',
      hits);
  }
  return pass(id, 'Every modal animation collapses under Reduce Motion');
};

// The cost claim belongs in the description, never the image (canon
// § Screenshot principles, § Long description structure). We scan every per-slot
// `caption` across all stores in qa/screenshots.config.json. The Josh Approved
// card (kind: "card", slot 4 since 2026-10-17) has no caption and is the
// deliberate brand exception (it carries the wedge by design), so it never
// trips this rule.
const CAPTION_PRICE_RE = /\bfree\b|\bpaywall\b|\bno ads\b|\bfor free\b|\bon sale\b|\bdiscount(?:ed)?\b|\b\d+%\s*off\b|\$\s*\d/i;

const ruleScreenshotCaptionNoPrice = () => {
  const cfgPath = join(appDir, 'qa', 'screenshots.config.json');
  if (!exists(cfgPath)) return skip('store/caption-no-price', 'No qa/screenshots.config.json');
  const cfg = readJson(cfgPath);
  if (!cfg || !cfg.stores || typeof cfg.stores !== 'object') {
    return skip('store/caption-no-price', 'screenshots.config.json has no stores map');
  }
  const hits = [];
  for (const [store, slots] of Object.entries(cfg.stores)) {
    if (!Array.isArray(slots)) continue;
    for (const slot of slots) {
      const cap = slot && typeof slot.caption === 'string' ? slot.caption : '';
      if (!cap) continue;
      const m = cap.match(CAPTION_PRICE_RE);
      if (m) hits.push(`${store}/${slot.id || '?'}: "${cap}" — price/promo word: "${m[0].trim()}"`);
    }
  }
  if (hits.length) {
    return fail('store/caption-no-price',
      'Screenshot caption carries a price/promo word — both Apple and Google Play reject price text baked into a screenshot (canon § Screenshot principles). Move the cost claim to the description ("free to use", near the top); keep captions function-only.',
      hits);
  }
  return pass('store/caption-no-price', 'No price/promo words in any screenshot caption');
};

// ---------- rule: screenshot slot order + caption length (canon § Screenshot principles, 2026-10-17) ----------
//
// Josh's 2026-10-17 store-media reset: slot 1 is the hero and is ALWAYS light
// mode; slots 2 and 3 are the top ASO-driving features; slot 4 is the Josh
// Approved card (it lived at slot 2 before this date); a dark-mode shot comes
// no earlier than slot 5; 3 to 5 shots per store is the FLOOR (target 6 to 8,
// Apple max 10, Play max 8); captions are benefits of at most 8 words. The
// pure `slotOrderFindings` is what --self-test proves. Severity split: a dark
// shot in slots 1 to 4, a set below the floor and a set over the store maximum
// FAIL (wrong on any day, and no active app has one); the card not at slot 4,
// a set below the target and a caption over 8 words WARN, because every app
// shipped with the card at slot 2 and two active apps carry a 10-word caption,
// and the re-capture is a per-app rollout (Workout Timer first). A warn keeps
// the old sets visible without turning the fleet red the day the standard
// changed; promote the three to FAIL once the rollout has reached every app.
const CAPTION_MAX_WORDS = 8;
const CARD_SLOT = 4;
const SHOTS_FLOOR = 3;
const SHOTS_TARGET = 6;
const SHOTS_MAX = { ios: 10, ipad: 10, android: 8, androidTablet: 8, chrome: 5 };

const slotOrderFindings = (stores) => {
  const fails = [];
  const warns = [];
  for (const [store, slots] of Object.entries(stores || {})) {
    if (!Array.isArray(slots) || !slots.length) continue;
    const n = slots.length;
    const max = SHOTS_MAX[store];
    if (n < SHOTS_FLOOR) fails.push(`${store}: ${n} slot(s), below the floor of ${SHOTS_FLOOR}`);
    else if (max && n > max) fails.push(`${store}: ${n} slots, over the store maximum of ${max}`);
    else if (n < SHOTS_TARGET && store !== 'chrome') warns.push(`${store}: ${n} slots, target is ${SHOTS_TARGET} to 8 (use the room: every top feature gets a shot)`);
    const cardIdx = slots.findIndex((x) => x && x.kind === 'card');
    const expected = Math.min(CARD_SLOT, n);
    if (cardIdx >= 0 && cardIdx + 1 !== expected) {
      warns.push(`${store}: Josh Approved card at slot ${cardIdx + 1}, canon puts it at slot ${CARD_SLOT} (last when the set is shorter than 4)`);
    }
    slots.forEach((slot, i) => {
      if (!slot) return;
      const dark = slot.theme === 'dark';
      if (dark && i === 0) fails.push(`${store}: slot 1 is dark; the hero is always light mode`);
      else if (dark && i + 1 < 5) fails.push(`${store}/${slot.id || '?'}: dark shot at slot ${i + 1}, no earlier than slot 5`);
      const cap = typeof slot.caption === 'string' ? slot.caption.trim() : '';
      if (cap) {
        const words = cap.split(/\s+/).filter(Boolean).length;
        if (words > CAPTION_MAX_WORDS) warns.push(`${store}/${slot.id || '?'}: caption is ${words} words, max ${CAPTION_MAX_WORDS}, and a benefit not a label ("${cap}")`);
      }
    });
  }
  return { fails, warns };
};

const ruleScreenshotSlotOrder = () => {
  const id = 'store/slot-order';
  const cfgPath = join(appDir, 'qa', 'screenshots.config.json');
  if (!exists(cfgPath)) return skip(id, 'No qa/screenshots.config.json');
  const cfg = readJson(cfgPath);
  if (!cfg || !cfg.stores || typeof cfg.stores !== 'object') return skip(id, 'screenshots.config.json has no stores map');
  const { fails, warns } = slotOrderFindings(cfg.stores);
  if (fails.length) {
    return fail(id, 'Screenshot set breaks the slot pattern (canon § Screenshot principles, 2026-10-17): slot 1 light, dark no earlier than slot 5, floor 3 and the store maximum.', [...fails, ...warns]);
  }
  if (warns.length) {
    return warn(id, 'Screenshot set is behind the 2026-10-17 standard: Josh Approved card at slot 4, target 6 to 8 shots, captions at most 8 words. Re-capture on the app\'s turn in the rollout (Workout Timer, then grocery-list and packing-list).', warns);
  }
  return pass(id, 'Screenshot slots follow the canon pattern (hero light, card at slot 4, dark at 5+, captions within 8 words)');
};

// ---------- runner ----------

// Committed demo GIFs must be framed correctly and free of the simulator home
// screen. The hard, fail-closed gate lives at production time in
// demo-capture.mjs; this is the committed-asset belt-and-suspenders. Cheap part
// (works everywhere incl. app-synced CI): every demo gif must carry a
// `.frame.json` device-frame spec — its absence means an ungated / legacy asset
// to re-render. Full part (factory only, where demo-frame-check.mjs + ffmpeg are
// present): run the gate and FAIL on a launcher/dims defect. Degrades to the
// cheap check when the module or ffmpeg is unavailable, so app CI never reds on it.
async function ruleDemoFramesValid({ appDir }) {
  const demoDir = join(appDir, 'store-assets', 'demos');
  if (!exists(demoDir)) return skip('demo/frames', 'no store-assets/demos');
  let gifs;
  try { gifs = readdirSync(demoDir).filter((f) => f.endsWith('.gif')); } catch { return skip('demo/frames', 'demos unreadable'); }
  if (!gifs.length) return skip('demo/frames', 'no demo gifs');

  let gate = null;
  try { gate = (await import(new URL('./demo-frame-check.mjs', import.meta.url).href)).checkDemoFile; } catch { /* app-synced context */ }
  let ffmpegOk = false;
  try { execSync('command -v ffmpeg && command -v ffprobe', { stdio: 'ignore' }); ffmpegOk = true; } catch { /* no ffmpeg */ }

  const results = [];
  for (const gif of gifs) {
    const gifPath = join(demoDir, gif);
    if (!exists(gifPath.replace(/\.gif$/, '.frame.json'))) {
      results.push(warn('demo/frame-spec', `${gif} has no frame-spec sidecar — re-render via demo-capture so it is gated`));
    }
    if (gate && ffmpegOk) {
      try {
        const res = gate(gifPath);
        const hard = res.findings.filter((f) => f.severity === 'fail' && f.check !== 'io');
        if (hard.length) results.push(fail('demo/frame-quality', `${gif} misframed or shows the home screen: ${hard.map((f) => f.message).join('; ')}`));
      } catch { /* decode error — leave to the production gate */ }
    }
  }
  return results.length ? results : pass('demo/frames', `${gifs.length} demo gif(s) carry a frame-spec`);
}

// ---------- rules: maintainability standards (engineering-standards.md §1, §6) ----------
//
// The mechanical half of the maintainability standards ratchet (05-maintainability
// Work item 4 / ticket eng-standards-ratchet). WARN, not FAIL — codify→backfill→
// shipgate, like the testing/i18n/theme tiers — so a real decomposition signal is
// surfaced without reddening CI while the current outliers (eng-oversized-screens)
// are decomposed in their own stages. Built false-positives-first: each keys on a
// mechanical fact (line count, dep count, repo-wide reference count), honours the
// same per-app escape as the UX rules (baseline "<id>/skip": true or ["Frag.tsx"]),
// and only names ceilings that engineering-standards.md already documents. No
// style-cop rules — these are predictive smells (a file to split, a dep to justify,
// dead code to drop), not formatting opinions.

// maint/file-size — the soft size ceilings from §1: screens ≤400, components ≤300,
// stores ≤350 lines. Pure data tables are exempt BY OMISSION — only screens/,
// components/, store/ are bucketed; data/ (seedCatalogData 1098, categoryKeywords
// 509), lib/, sync/ are never counted. A file over its ceiling is a decomposition
// signal, not a hard gate.
const SIZE_CEILINGS = [
  { dir: 'screens/', ceiling: 400, label: 'screen' },
  { dir: 'components/', ceiling: 300, label: 'component' },
  { dir: 'store/', ceiling: 350, label: 'store' },
];
const ruleFileSizeCeiling = () => {
  const id = 'maint/file-size';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "maint/file-size/skip"');
  const files = srcSourceFiles();
  if (!files.length) return skip(id, 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    const relSrc = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    if (relSrc.endsWith('.d.ts')) continue;
    const bucket = SIZE_CEILINGS.find((b) => relSrc.startsWith(b.dir));
    if (!bucket) continue;                                   // data/ tables, lib/, sync/ exempt
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (raw == null) continue;
    const lines = raw.split(/\r?\n/).length;
    if (lines > bucket.ceiling) {
      hits.push(`${rel}: ${lines} lines > ${bucket.ceiling}-line ${bucket.label} ceiling — extract a cohesive sub-view or hook`);
    }
  }
  if (hits.length) {
    return warn(id,
      'A screen/component/store file is over its soft size ceiling (screens ≤400, components ≤300, stores ≤350; pure data tables exempt) — a decomposition signal. Split it, or record a deliberate exception in qa/baseline.json "maint/file-size/skip": ["File.tsx"]', hits);
  }
  return pass(id, 'Screen/component/store files are within their size ceilings');
};

// maint/dep-budget — §6 dependency policy: every dep is a liability. The RN fleet
// runs 24–39 runtime deps (Expo modularity inflates the raw count); a jump past
// the budget signals a cluster of non-platform deps to justify. WARN; the per-app
// budget can be raised with baseline "maint/dep-budget": <n> when growth is
// justified (distinct key from the "/skip" escape).
const RUNTIME_DEP_BUDGET = 48; // fleet max 39 (grocery-list) as of 2026-07 + headroom
const ruleDepBudget = () => {
  const id = 'maint/dep-budget';
  if (surface !== 'rn') return skip(id, 'Not an RN app'); // budget is calibrated to the RN fleet
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "maint/dep-budget/skip"');
  const pkg = readJson(join(appDir, 'package.json'));
  if (!pkg) return skip(id, 'No package.json');
  const n = Object.keys(pkg.dependencies || {}).length;
  const budget = typeof baseline['maint/dep-budget'] === 'number' ? baseline['maint/dep-budget'] : RUNTIME_DEP_BUDGET;
  if (n > budget) {
    return warn(id,
      `${n} runtime dependencies exceed the budget of ${budget} — prefer Expo/stdlib and state a one-line justification per addition (§6). Raise the per-app budget in qa/baseline.json "maint/dep-budget": ${n} if this growth is justified`,
      [`package.json declares ${n} entries under "dependencies"`]);
  }
  return pass(id, `${n} runtime dependencies within the budget of ${budget}`);
};

// maint/orphaned-export was PROTOTYPED and DROPPED (2026-07-03, ticket
// eng-standards-ratchet). A grep-based "exported symbol referenced nowhere else"
// rule cannot meet the false-positives-first bar under the shell/app boundary:
// the app shell OVERWRITE-SYNCS a full canonical API surface (kv.ts accessors,
// EmptyState/ScreenHeader/SettingsAbout, backup/log helpers) into every app, and
// an app that wires only a subset is NOT carrying dead code — those exports are
// shared scaffolding by design. Tested against the fleet it flagged ~20 such
// shell exports per app as "remove it" — exactly wrong advice. Separating true
// app-authored dead code from shell-provided-unused-API would require coupling
// qa-canonical to the shell file map (unavailable in the app-synced CI context)
// plus reserved-config awareness. Deferred to a tsserver/ts-morph-grade pass;
// the two clean, predictive rules above ship instead.

// ---------- rules: UX interaction patterns (Uplevel-3 T3, 03-functional-ux-depth) ----------
//
// Deterministic checks for the UX defect class Josh keeps hitting on-device —
// unreachable actions, dead-end lists, un-confirmed destructive taps. WARN by
// default (codify→backfill→shipgate, like the testing/i18n/theme tiers);
// promote a per-app to FAIL with qa/baseline.json "ux/enforce": true once the
// backfill stage closes its gaps. Built FALSE-POSITIVES-FIRST: each keys on real
// JSX/usage (comments stripped so prose never matches), errs toward SILENCE, and
// honours the same per-app escape as the other UX rules (baseline "<id>/skip":
// true, or an array of path fragments). Each rule's pure core is self-tested
// (`node qa-canonical.mjs --self-test`) against a known-bad + known-good string.
const enforceUx = baseline['ux/enforce'] === true;
const uxWarn = (id, message, detail) => (enforceUx ? fail : warn)(id, message, detail);

// The pressable elements whose OWN tap target we measure. Children (an icon View
// inside a larger pressable) are never inspected — we only read the pressable's
// own `style`, so an icon-inside-a-bigger-button case can't false-positive.
const PRESSABLE_TAGS = ['Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback'];

// Return the opening JSX tag substring starting at `<` index `ltIdx` — the text
// up to and including the `>` that closes the tag, brace/string-aware so a `>`
// inside an attribute expression (`onPress={a > b ? …}`) or string doesn't end it.
const openingTag = (code, ltIdx) => {
  let depth = 0, state = 'code';
  for (let i = ltIdx; i < code.length; i++) {
    const ch = code[i];
    if (state === 'code') {
      if (ch === '{') depth++;
      else if (ch === '}') { if (depth > 0) depth--; }
      else if (ch === "'") state = 'sq';
      else if (ch === '"') state = 'dq';
      else if (ch === '`') state = 'tpl';
      else if (ch === '>' && depth === 0) return code.slice(ltIdx, i + 1);
    } else {
      if (ch === '\\') { i++; continue; }
      if (state === 'sq' && ch === "'") state = 'code';
      else if (state === 'dq' && ch === '"') state = 'code';
      else if (state === 'tpl' && ch === '`') state = 'code';
    }
  }
  return code.slice(ltIdx);
};

// Pull the balanced {…} value of a JSX attribute out of an opening tag, or null.
const attrBraceValue = (tag, attr) => {
  const m = new RegExp(`\\b${attr}\\s*=\\s*\\{`).exec(tag);
  if (!m) return null;
  const open = tag.indexOf('{', m.index);
  const bal = matchBalanced(tag, open, '{', '}');
  return bal ? bal.inner.trim() : null;
};

// Resolve a named style (`styles.foo` / `s.foo`) to its object body from the
// file's StyleSheet.create block(s). Best-effort: returns '' when not found.
const resolveNamedStyle = (code, name) => {
  const re = new RegExp(`\\b${name}\\s*:\\s*\\{`, 'g');
  let m;
  while ((m = re.exec(code)) !== null) {
    const open = code.indexOf('{', m.index);
    const bal = matchBalanced(code, open, '{', '}');
    if (bal) return bal.inner;
  }
  return '';
};

// A numeric size literal < 44 on the pressable's own style; `target.min` / a
// hitSlop token / a percentage or variable size are all non-matches (pass).
const STYLE_SIZE_RE = /\b(minHeight|height|minWidth|width)\s*:\s*(\d+(?:\.\d+)?)\b/g;
const TARGET_TOKEN_RE = /\btarget\s*\.\s*min\b|\bMIN(?:_TAP)?_TARGET\b|\bhitSlop\b/;

// Pure core (self-tested): find pressables whose own style sets a sub-44 size and
// carry no hitSlop. Known blind spots (deliberate — err toward silence): sizes
// from variables/props/computed expressions, styles defined in another file,
// percentage/`'auto'` widths, and array-of-conditional styles beyond the named
// refs we can resolve. A miss is safer than nagging on a healthy screen.
const detectSmallTouchTargets = (code) => {
  const hits = [];
  for (const tag of PRESSABLE_TAGS) {
    const re = new RegExp(`<\\s*${tag}\\b`, 'g');
    let m;
    while ((m = re.exec(code)) !== null) {
      const openTag = openingTag(code, m.index);
      if (/\bhitSlop\b/.test(openTag)) continue;             // expanded target → fine
      const styleVal = attrBraceValue(openTag, 'style');
      if (styleVal == null) continue;                        // no own style to measure
      let styleText = styleVal;
      for (const ref of styleVal.matchAll(/\b(?:styles?|s|st)\.(\w+)/g)) {
        styleText += '\n' + resolveNamedStyle(code, ref[1]);
      }
      // A shadow/text-shadow offset is `{ width: 0, height: 4 }` — a shadow
      // vector, NOT a tap-target dimension. Strip these before measuring so a
      // FAB's own `shadowOffset: { width: 0 }` doesn't read as a 0dp target
      // (packing-list FAB, found 2026-07-08 T3 backfill).
      styleText = styleText.replace(/(?:shadowOffset|textShadowOffset)\s*:\s*\{[^}]*\}/g, '');
      if (TARGET_TOKEN_RE.test(styleText)) continue;         // uses target.min / hitSlop → fine
      STYLE_SIZE_RE.lastIndex = 0;
      let sm, small = null;
      while ((sm = STYLE_SIZE_RE.exec(styleText)) !== null) {
        if (parseFloat(sm[2]) < 44) { small = `${sm[1]}: ${sm[2]}`; break; }
      }
      if (small) {
        const line = code.slice(0, m.index).split(/\r?\n/).length;
        hits.push({ line, detail: `<${tag}> own style sets ${small} (< 44dp) and passes no hitSlop — tap target below the 44dp floor (raise the size, add hitSlop, or use target.min)` });
      }
    }
  }
  return hits;
};

const ruleTouchTargetMin = () => {
  const id = 'ux/touch-target-min';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/touch-target-min/skip"');
  const files = srcSourceFiles().filter((f) => {
    const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    return rel.startsWith('screens/') || rel.startsWith('components/');
  });
  if (!files.length) return skip(id, 'No screen/component source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    for (const h of detectSmallTouchTargets(stripComments(raw))) hits.push(`${rel}:${h.line}: ${h.detail}`);
  }
  if (hits.length) {
    return uxWarn(id,
      'Touch target below 44dp — a pressable\'s own style sets a sub-44 height/width with no hitSlop. A user (especially large-finger / motor-impaired) can miss it. Raise the size to 44, add hitSlop, or size from target.min', hits);
  }
  return pass(id, 'No pressables with a sub-44dp own size and no hitSlop');
};

// Pure core (self-tested): a FlatList/SectionList surface that offers no empty
// state. Returns null when the file renders no list (not applicable), false when
// it renders one WITH an empty surface (EmptyState / ListEmptyComponent / a
// zero-length branch), true when a list has NO empty surface. Blind spot: an
// empty state driven by a pre-computed boolean (`isEmpty`) reads as missing — a
// WARN worth a look, cleared by rendering <EmptyState/> or a baseline skip.
const LIST_RE = /<\s*(?:FlatList|SectionList)\b/;
const EMPTY_SURFACE_RE = /ListEmptyComponent|<\s*EmptyState\b|\.length\s*(?:===?|!==?|<|<=|>|>=)\s*\d|!\s*\w[\w.]*\.length|\.length\s*\?/;
const detectMissingEmptyState = (code) => {
  if (!LIST_RE.test(code)) return null;
  return !EMPTY_SURFACE_RE.test(code);
};

const ruleEmptyStatePresent = () => {
  const id = 'ux/empty-state-present';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/empty-state-present/skip"');
  const files = srcSourceFiles().filter((f) => {
    const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    return rel.startsWith('screens/') || rel.startsWith('components/');
  });
  if (!files.length) return skip(id, 'No screen/component source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    if (detectMissingEmptyState(stripComments(raw)) === true) {
      hits.push(`${rel}: renders a FlatList/SectionList but no <EmptyState/> / ListEmptyComponent / zero-length branch — the first-run / all-cleared screen is blank`);
    }
  }
  if (hits.length) {
    return uxWarn(id,
      'List with no empty state — a FlatList/SectionList surface must render an empty state (the canon § First-run moment bar): <EmptyState/>, ListEmptyComponent, or a zero-length branch to an alternative surface, so the first-run and all-cleared screens are never blank', hits);
  }
  return pass(id, 'Every list surface renders an empty state');
};

// ---------- ux/list-footer-pinned ----------
//
// FlatList/SectionList wrap ListFooterComponent in a cell of their own, only as
// tall as the footer, so the canonical `marginTop: 'auto'` footer holder has
// nothing to push against: on a short list the Support / Send feedback footer
// sits right under the last row and a FAB lifted by footerHeight hangs
// mid-screen (home-maintenance, Josh 2026-11-29; defect home-maintenance-20261129-2).
// The fix is `ListFooterComponentStyle={{ flexGrow: 1, justifyContent: 'flex-end' }}`
// on the list. Pure core (self-tested): null when the file hands no funding
// footer to a list, true when it does with no ListFooterComponentStyle.
const detectUnpinnedListFooter = (code) => {
  if (!/\bListFooterComponent\s*=\s*\{/.test(code)) return null;
  if (!/<\s*FundingFooter\b|marginTop\s*:\s*['"]auto['"]/.test(code)) return null;
  return !/\bListFooterComponentStyle\b/.test(code);
};

const ruleListFooterPinned = () => {
  const id = 'ux/list-footer-pinned';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/list-footer-pinned/skip"');
  const files = srcSourceFiles().filter((f) => !/[\\/]__tests__[\\/]/.test(f));
  if (!files.length) return skip(id, 'No src/ source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (raw && detectUnpinnedListFooter(stripComments(raw)) === true) {
      hits.push(`${rel}: hands the support footer to a list as ListFooterComponent with no ListFooterComponentStyle — add { flexGrow: 1, justifyContent: 'flex-end' } or it sits under the last row on a short list`);
    }
  }
  if (hits.length) {
    return uxWarn(id, "List footer not pinned — a FlatList/SectionList's footer cell needs ListFooterComponentStyle to reach the bottom of a short list", hits);
  }
  return pass(id, 'Every list-hosted support footer is pinned to the bottom');
};

// ---------- ux/fab-footer-clearance ----------
//
// App-shell geometry invariant. On a screen that lifts a floating action button
// above a bottom-anchored FundingFooter, the scroll content's bottom padding is
// what decides whether the "+" button covers the footer's Support / Send
// feedback row. All offsets measured up from the scroll view's bottom edge:
//
//   footer box   [P, P + H]                 P = contentContainer paddingBottom
//   footer text  starts at P + H - space.s5 H = measured footerHeight
//   FAB bottom   H + LIFT                   (style `bottom: footerHeight + LIFT`)
//
// The FAB intrudes into the footer's buttons exactly when H + LIFT < P + H -
// space.s5 — H cancels, so the whole thing reduces to `P > LIFT + space.s5`,
// independent of screen size, font scale and device. That is the ceiling this
// rule enforces (LIFT is read from the FAB's own style, so it stays honest if an
// app lifts by something other than space.s4).
//
// Why it exists: packing-list's v1.0.7 funding-footer restyle anchored the
// footer to the bottom of the scroll but left the legacy space.s9 (64px) padding
// from when the footer scrolled inline, putting the FAB 52px into the footer and
// clipping "Send feedback" on every device. 16 device-matrix cells went red
// before anyone read it as a real UX defect (defect packing-list-20260801-2,
// oracle-kind learning; sessions/2026-08-01-packing-list-fab-footer-clearance.md).
//
// FALSE-POSITIVES-FIRST. It fires only on the exact canonical pairing — a
// <FundingFooter/> plus a FAB lifted by `footerHeight + <token>` plus a resolvable
// numeric paddingBottom. A screen with an inline (ListFooterComponent) funding
// footer and no lifted FAB — grocery-list's home — is not this shape and is never
// flagged. Anything it cannot resolve to a number is silence, not a warning.
const SPACE_SCALE = { s0: 0, s1: 2, s2: 4, s3: 8, s4: 12, s5: 16, s6: 20, s7: 24, s8: 48, s9: 64 };
const FAB_LIFT_RE = /\bbottom\s*:\s*footerHeight\s*\+\s*([A-Za-z0-9_.\s+]+?)\s*[,}]/;

// Evaluate a spacing expression made only of `space.sN` tokens and numeric
// literals joined by `+` (`space.s9`, `space.s4 + space.s5`, `12`). Anything
// else — a variable, a function call, arithmetic we don't model — is null,
// which the caller reads as "cannot judge, stay silent".
const evalSpaceExpr = (expr) => {
  const src = String(expr || '').trim();
  if (!src) return null;
  let total = 0;
  for (const term of src.split('+')) {
    const t = term.trim();
    const tok = /^(?:space|spacing)\s*\.\s*(s\d+)$/.exec(t);
    if (tok) {
      if (!(tok[1] in SPACE_SCALE)) return null;
      total += SPACE_SCALE[tok[1]];
      continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(t)) { total += parseFloat(t); continue; }
    return null;
  }
  return total;
};

// Pure core (self-tested). `code` is the screen source (comments stripped);
// `styleCode` is that source plus any co-located `styles.ts` module it imports,
// because the app-shell convention splits a screen's JSX from its makeStyles
// factory. Returns [] when the file is not the FAB-over-anchored-footer shape or
// the padding cannot be resolved; otherwise one hit describing the overlap.
const detectFabFooterClearance = (code, styleCode = code) => {
  if (!/<\s*FundingFooter\b/.test(code)) return [];
  const lift = FAB_LIFT_RE.exec(code);
  if (!lift) return [];                                   // no lifted FAB → not this geometry
  const liftPx = evalSpaceExpr(lift[1]);
  if (liftPx == null) return [];
  const ceiling = liftPx + SPACE_SCALE.s5;                 // the footer's own paddingTop
  const attr = /\bcontentContainerStyle\s*=\s*\{/.exec(code);
  if (!attr) return [];
  const bal = matchBalanced(code, code.indexOf('{', attr.index), '{', '}');
  if (!bal) return [];
  let styleText = bal.inner;
  for (const ref of bal.inner.matchAll(/\b(?:styles?|s|st)\.(\w+)/g)) {
    styleText += '\n' + resolveNamedStyle(styleCode, ref[1]);
  }
  const pad = /\bpaddingBottom\s*:\s*([^,}\n]+)/.exec(styleText);
  if (!pad) return [];
  const padPx = evalSpaceExpr(pad[1]);
  if (padPx == null || padPx <= ceiling) return [];
  const line = code.slice(0, attr.index).split(/\r?\n/).length;
  return [{
    line,
    detail: `scroll content paddingBottom is ${pad[1].trim()} (${padPx}px) but the FAB is lifted by ${lift[1].trim()} — the ceiling is that lift + space.s5 = ${ceiling}px, so the + button covers ${padPx - ceiling}px of the footer's Support / Send feedback row`,
  }];
};

const ruleFabFooterClearance = () => {
  const id = 'ux/fab-footer-clearance';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/fab-footer-clearance/skip"');
  const files = srcSourceFiles().filter((f) => {
    const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    return rel.startsWith('screens/') || rel.startsWith('components/');
  });
  if (!files.length) return skip(id, 'No screen/component source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const code = stripComments(raw);
    // The styles usually live in a co-located `styles.ts` the screen imports
    // (`./tripsHome/styles`), so gather those too or the padding is unresolvable.
    let styleCode = code;
    for (const imp of code.matchAll(/from\s+['"](\.[^'"]*styles)['"]/g)) {
      for (const ext of ['.ts', '.tsx']) {
        const p = join(dirname(f), imp[1] + ext);
        const t = readText(p);
        if (t) { styleCode += '\n' + stripComments(t); break; }
      }
    }
    for (const h of detectFabFooterClearance(code, styleCode)) hits.push(`${rel}:${h.line}: ${h.detail}`);
  }
  if (hits.length) {
    return uxWarn(id,
      'FAB covers the funding footer — on a screen pairing a lifted floating action button with the bottom-anchored FundingFooter, the scroll content\'s paddingBottom must stay at or under the FAB\'s lift + space.s5, or the + button sits on top of Support / Send feedback (packing-list v1.0.7, 16 red device cells)', hits);
  }
  return pass(id, 'No FAB overlapping a funding footer');
};

// Pure core (self-tested): destructive data deletes that sit in a file with no
// confirm/undo. Returns null when the file has no destructive call, false when a
// confirm (Alert.alert / confirm*() / <Confirm…) or an `undo` identifier is
// present, else the unguarded call sites.
//
// The verb is a camelCase data action — deleteKit(, removeStaple(, store.deleteList( —
// NOT a bare `.remove(` / `.delete(`. That lower-case dot-form is dominated by
// event-subscription cleanup (`subscription.remove()`, `AppState.addEventListener(…).remove()`)
// and Set/Map `.delete(x)`, none of which are user-data deletes — matching it
// trained the linter to cry wolf on every modal's listener teardown (grocery-list
// had 6 such false hits). So we require a Capital after the verb (a named data
// action) and additionally denylist the camelCase framework removers. Blind
// spots (err toward silence): a lower-case `list.remove(item)` data delete is not
// matched; a confirm that lives in a different file than the delete reads as
// unguarded (fires) — cleared by co-locating the confirm or a baseline skip.
const DELETE_CALL_RE = /\b(?:delete|remove)([A-Z]\w*)\s*\(/g;
const DELETE_DENYLIST = /\b(?:removeListener|removeEventListener|removeAllListeners|removeItem|removeChangeListener|removeSubscription|removeChild|removeClippedSubviews)\b/;
// `undo` is matched as a substring (not a bounded word): real undo affordances
// are camelCase identifiers — showUndoToast, undoDelete, handleUndo — where the
// token is embedded, not standalone. Comments are already stripped, so a prose
// "undo" can't match.
// A guard is: an Alert.alert, a confirm*( call, a <Confirm…> element, an `undo`
// affordance, OR the canonical cross-platform `useConfirm()` primitive (its
// `confirm.open({…})` opens a titled Cancel/Confirm card — grocery-list's Dialogs,
// added 2026-07-08 for the T3 destructive-confirm backfill). `confirm.open(` is
// not caught by `confirm\w*\(` (the dot breaks the \w run), so match it explicitly.
const CONFIRM_OR_UNDO_RE = /\bAlert\s*\.\s*alert\s*\(|\bconfirm\w*\s*\(|\buseConfirm\b|<\s*Confirm|undo/i;
// A remove<Noun>( that has a symmetric add<Noun>( / set<Noun>( in the same file
// is a reversible TOGGLE (mark/unmark a "usual", pin/unpin), not an unrecoverable
// data delete — one tap flips it straight back. Matching it trained the linter to
// cry wolf on every toggle (grocery-list's ItemEditor `toggleUsual`: addStaple /
// removeStaple). So a remove whose noun has a same-file add/set counterpart is
// excused (found 2026-07-08, T3 backfill).
const hasToggleCounterpart = (code, noun) =>
  new RegExp(`\\b(?:add|set)${noun}\\s*\\(`).test(code);
const detectUnconfirmedDeletes = (code) => {
  const hasGuard = CONFIRM_OR_UNDO_RE.test(code);
  const hits = [];
  DELETE_CALL_RE.lastIndex = 0;
  let m;
  while ((m = DELETE_CALL_RE.exec(code)) !== null) {
    const window = code.slice(Math.max(0, m.index - 24), m.index + m[0].length + 4);
    if (DELETE_DENYLIST.test(window)) continue;
    if (/^remove/.test(m[0]) && hasToggleCounterpart(code, m[1])) continue; // reversible toggle
    const line = code.slice(0, m.index).split(/\r?\n/).length;
    hits.push({ line, call: `${m[0].trim()}` });
  }
  if (!hits.length) return null;
  return hasGuard ? false : hits;
};

const ruleDestructiveConfirm = () => {
  const id = 'ux/destructive-confirm';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/destructive-confirm/skip"');
  const files = srcSourceFiles().filter((f) => {
    const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    return rel.startsWith('screens/') || rel.startsWith('components/');
  });
  if (!files.length) return skip(id, 'No screen/component source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    const found = detectUnconfirmedDeletes(stripComments(raw));
    if (Array.isArray(found)) {
      for (const h of found) hits.push(`${rel}:${h.line}: ${h.call} — deletes user data with no Alert.alert confirm and no undo in this file`);
    }
  }
  if (hits.length) {
    return uxWarn(id,
      'Destructive action with no confirm or undo — a delete*/remove* of user data fires from a screen/component that has no Alert.alert confirmation and no undo affordance. A mis-tap is unrecoverable. Wrap it in a confirm, or offer undo (canon § Interaction safety)', hits);
  }
  return pass(id, 'Destructive actions confirm or offer undo');
};

// ---------- rule: ux/multiline-notes (ticket ux-multiline-notes-lint) ----------
//
// A notes/description/free-text TextInput that is not `multiline` spills text:
// a long note wraps visually while the gray box stays one line tall and the
// text hangs outside it (home-maintenance #3; reference fix 43fa2ee = multiline
// + textAlignVertical:'top' + vertical padding). Recurs across the fleet —
// every shell app has a notes/description-class field. WARN.
//
// Notes-class detection is token-based (camelCase/snake/i18n-key aware) so
// `taskNotes`, `setNotes`, `placeholder={t('task.notesPlaceholder')}` all match
// while `title`/`name` bindings and search fields ("Search notes") stay silent.
// Errs toward silence: only a literal <TextInput> whose opening tag carries a
// notes-class token is inspected.

const NOTES_TOKENS = ['note', 'notes', 'description', 'memo', 'bio'];
const NOTES_EXCLUDE_TOKENS = ['search', 'filter', 'query'];

// Lowercased identifier-ish tokens of an opening tag, split on camel humps and
// non-alphanumerics, so both `notesPlaceholder` and `'task.notesPlaceholder'`
// yield the token `notes`.
const tagTokens = (tag) => {
  const out = new Set();
  for (const word of tag.match(/[A-Za-z][A-Za-z0-9]*/g) || []) {
    for (const part of word.split(/(?=[A-Z])/)) out.add(part.toLowerCase());
  }
  return out;
};

// Pure core (self-tested). Returns hits for notes-class TextInputs that either
// lack `multiline` (the shipping defect) or are multiline without a reachable
// textAlignVertical (prop on the tag, or resolvable from the file's named
// styles — Android centers the caret without it). Blind spots (deliberate):
// custom input wrappers, styles imported from another file.
const detectSingleLineNotesInputs = (code) => {
  const hits = [];
  const re = /<\s*TextInput\b/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const tag = openingTag(code, m.index);
    const tokens = tagTokens(tag);
    if (!NOTES_TOKENS.some((t) => tokens.has(t))) continue;
    if (NOTES_EXCLUDE_TOKENS.some((t) => tokens.has(t))) continue;
    const line = code.slice(0, m.index).split(/\r?\n/).length;
    const hasMultiline = /\bmultiline\b/.test(tag) && !/\bmultiline\s*=\s*\{\s*false\s*\}/.test(tag);
    if (!hasMultiline) {
      hits.push({ line, detail: 'notes-class <TextInput> lacks multiline — a long note wraps visually while the box stays one line tall (add multiline + textAlignVertical:"top" + vertical padding)' });
      continue;
    }
    if (/\btextAlignVertical\b/.test(tag)) continue;
    let styleText = attrBraceValue(tag, 'style') || '';
    for (const ref of styleText.matchAll(/\b(?:styles?|s|st)\.(\w+)/g)) {
      styleText += '\n' + resolveNamedStyle(code, ref[1]);
    }
    if (/\btextAlignVertical\b/.test(styleText)) continue;
    hits.push({ line, detail: 'multiline notes <TextInput> has no textAlignVertical:"top" (prop or style) — Android centers the caret in the grown box' });
  }
  return hits;
};

const ruleMultilineNotes = () => {
  const id = 'ux/multiline-notes';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/multiline-notes/skip"');
  const files = srcSourceFiles().filter((f) => {
    const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
    return rel.startsWith('screens/') || rel.startsWith('components/');
  });
  if (!files.length) return skip(id, 'No screen/component source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    const raw = readText(f);
    if (!raw) continue;
    for (const h of detectSingleLineNotesInputs(stripComments(raw))) hits.push(`${rel}:${h.line}: ${h.detail}`);
  }
  if (hits.length) {
    return uxWarn(id,
      'Notes/description TextInput not shaped for free text — single-line note boxes spill long text outside the box. Make the field multiline with textAlignVertical:"top" and vertical padding (reference: home-maintenance 43fa2ee)', hits);
  }
  return pass(id, 'Notes/description TextInputs are multiline with top-aligned text');
};

// ---------- rules: the 2026-12-12 dogfooding paper cuts (Relationships) ----------
//
// Josh used one app for a few days and hit nine small things. Three of them are
// shapes a linter can see, so it looks for them now in every app.

// Text between the braces of a JSX attribute opening at `open` ('{').
const attrBody = (code, open) => matchBalanced(code, open, '{', '}')?.inner ?? '';

// Pure core (self-tested): ux/live-field-keeps-typing. A store action that trims
// its text and is called from an onChange/onChangeText runs on EVERY keystroke,
// so "Mary " becomes "Mary" before "Ann" can follow: the field silently can't
// hold a space (Relationships shipped this in both the name and "How you met").
// A blank GUARD (`if (!text.trim()) return`) is fine and doesn't count.
const detectLiveTrim = (storeCode, uiCode) => {
  const hits = [];
  const re = /\b(\w+)\s*:\s*\(([^()]*)\)\s*=>\s*\{/g;
  let m;
  while ((m = re.exec(storeCode)) !== null) {
    const body = attrBody(storeCode, m.index + m[0].length - 1);
    const params = m[2].split(',').map((x) => x.trim().split(/[:=?\s]/)[0]).filter(Boolean);
    const trimmed = params.find((x) => new RegExp(`(?<![!\\w.])${x}\\.trim\\(\\)`).test(body));
    if (!trimmed) continue;
    const call = new RegExp(`\\b${m[1]}\\s*\\(`);
    const attr = /\bonChange(?:Text)?\s*=\s*\{/g;
    let a;
    while ((a = attr.exec(uiCode)) !== null) {
      if (call.test(attrBody(uiCode, a.index + a[0].length - 1))) {
        hits.push({ action: m[1], param: trimmed });
        break;
      }
    }
  }
  return hits;
};

// Pure core (self-tested): ux/saved-entries-editable. A store that can add an
// entry must be able to change it and remove it. Add-only means a typo is
// permanent; add-and-remove means retyping it. Matching is on the noun's last
// word, so addKitItems is satisfied by updateItem or setItemNote. Not entries,
// so skipped: bulk seeding (addFromLibrary) and on/off membership (addStaple
// next to isStaple). A bare setName / setNote / setText edits the store's items.
const detectUneditableEntries = (storeCode) => {
  const names = [...new Set([...storeCode.matchAll(/^\s*(\w+)\s*:\s*(?:async\s*)?\(/gm)].map((m) => m[1]))];
  const hits = [];
  for (const n of names) {
    const noun = /^add([A-Z]\w*)$/.exec(n)?.[1];
    if (!noun || /^(?:From|All|Many)/.test(noun) || names.includes(`is${noun}`)) continue;
    const word = noun.match(/[A-Z][a-z0-9]*/g).pop().replace(/s$/, '');
    const has = (verbs) => names.some((x) => new RegExp(`^(?:${verbs})\\w*${word}`).test(x));
    const genericEdit = /^(?:Item|Entry)$/.test(word) && names.some((x) => /^set(?:Name|Note|Text|Title)$/.test(x));
    const missing = [];
    if (!genericEdit && !has('update|edit|set|rename|change|patch')) missing.push('edit');
    if (!has('remove|delete|clear')) missing.push('delete');
    if (missing.length) hits.push({ action: n, missing });
  }
  return hits;
};

// Pure core (self-tested): ux/commit-dismisses-keyboard. A handler that empties a
// field is the end of that entry. If nothing in the file ever puts the keyboard
// away, tapping the button leaves it covering half the screen. Deliberate
// rapid-fire entry (submitBehavior="submit" / blurOnSubmit={false}) is exempt, as
// are search boxes, where clearing isn't committing.
const detectKeyboardLeftUp = (code) => {
  if (/Keyboard\s*\.\s*dismiss\s*\(|\.blur\s*\(|submitBehavior\s*=\s*["']submit["']|blurOnSubmit\s*=\s*\{\s*false/.test(code)) return [];
  const hits = [];
  const re = /<\s*TextInput\b/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const bound = /^\w+$/.exec((attrBraceValue(openingTag(code, m.index), 'value') || '').trim())?.[0];
    if (!bound || /search|query|filter/i.test(bound)) continue;
    const setter = `set${bound[0].toUpperCase()}${bound.slice(1)}`;
    const clear = new RegExp(`\\b${setter}\\(\\s*(?:''|"")\\s*\\)`).exec(code);
    if (clear) hits.push({ line: code.slice(0, clear.index).split(/\r?\n/).length, field: bound });
  }
  return hits;
};

const srcFilesUnder = (...dirs) => srcSourceFiles().filter((f) => {
  const rel = relative(join(appDir, 'src'), f).replace(/\\/g, '/');
  return dirs.some((d) => rel.startsWith(`${d}/`));
});

const ruleLiveFieldKeepsTyping = () => {
  const id = 'ux/live-field-keeps-typing';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/live-field-keeps-typing/skip"');
  const stores = srcFilesUnder('store', 'state');
  if (!stores.length) return skip(id, 'No src/store');
  const ui = srcFilesUnder('screens', 'components').map((f) => stripComments(readText(f) || '')).join('\n');
  const hits = [];
  for (const f of stores) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    for (const h of detectLiveTrim(stripComments(readText(f) || ''), ui)) {
      hits.push(`${rel}: ${h.action}() trims "${h.param}" and runs on every keystroke`);
    }
  }
  if (hits.length) {
    return uxWarn(id, 'A live text field loses spaces — its store action trims on every keystroke, so a second word can never be typed. Store what was typed; trim when displaying or on an explicit save', hits);
  }
  return pass(id, 'No live field trims as you type');
};

const ruleSavedEntriesEditable = () => {
  const id = 'ux/saved-entries-editable';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/saved-entries-editable/skip"');
  const stores = srcFilesUnder('store', 'state');
  if (!stores.length) return skip(id, 'No src/store');
  const hits = [];
  for (const f of stores) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    for (const h of detectUneditableEntries(stripComments(readText(f) || ''))) {
      hits.push(`${rel}: ${h.action}() has no matching ${h.missing.join(' or ')}`);
    }
  }
  if (hits.length) {
    return warn(id, 'Something a person can save can\'t be changed or removed afterwards. Every saved entry is a row that opens its editor (change it, delete it behind a confirm)', hits);
  }
  return pass(id, 'Every add has an edit and a delete');
};

const ruleCommitDismissesKeyboard = () => {
  const id = 'ux/commit-dismisses-keyboard';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "ux/commit-dismisses-keyboard/skip"');
  const files = srcFilesUnder('screens', 'components');
  if (!files.length) return skip(id, 'No screen/component source files');
  const hits = [];
  for (const f of files) {
    const rel = relative(appDir, f);
    if (ruleSkipsFile(id, rel)) continue;
    for (const h of detectKeyboardLeftUp(stripComments(readText(f) || ''))) {
      hits.push(`${rel}:${h.line}: "${h.field}" is cleared on commit but the keyboard stays up`);
    }
  }
  if (hits.length) {
    return uxWarn(id, 'Committing an entry leaves the keyboard covering the screen. Call Keyboard.dismiss() in the handler, or set submitBehavior="submit" if rapid-fire entry is the point', hits);
  }
  return pass(id, 'Committing an entry puts the keyboard away');
};

// ---------- rule: sync/status-honesty-wired (ticket linter-shared-sync-status-honesty-wiring) ----------
//
// A shared-sync consumer whose engine constructs DropBoxTransport but never
// consumes the delivery-rejection signal (the 5th `onPublishResult` constructor
// arg / `status.publishRejected`) can render "Connected" while every publish is
// silently rejected by relays — the sync-status indicator lies. grocery-list is
// the exemplar (src/sync/index.ts wires onPublishResult → markDelivered).
// transport.ts / status.ts are the overwrite-synced template and always contain
// the tokens, so only app-owned sync files count as wiring. WARN.

const SYNC_TEMPLATE_FILES = new Set(['transport.ts', 'status.ts', 'crypto.ts', 'share.ts', 'mergeRecordSet.ts']);

// Pure core (self-tested) over [{ name, rel, code }] of the app's non-test
// src/sync files (comments stripped). Returns null when no app-owned file
// constructs DropBoxTransport (not a shared-sync consumer / template-only),
// false when the rejection signal is wired, or the offending file list.
const detectStatusHonestyGap = (syncFiles) => {
  const own = syncFiles.filter((f) => !SYNC_TEMPLATE_FILES.has(f.name));
  const constructors = own.filter((f) => /new\s+DropBoxTransport\s*\(/.test(f.code));
  if (!constructors.length) return null;
  const wired = own.some((f) => /\b(?:onPublishResult|markDelivered|publishRejected)\b/.test(f.code));
  return wired ? false : constructors.map((f) => f.rel);
};

const ruleSyncStatusHonestyWired = () => {
  const id = 'sync/status-honesty-wired';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  if (ruleSkipsAll(id)) return skip(id, 'Disabled via qa/baseline.json "sync/status-honesty-wired/skip"');
  const syncDir = join(appDir, 'src', 'sync');
  if (!exists(syncDir)) return skip(id, 'No src/sync (not a shared-sync consumer)');
  const files = srcSourceFiles()
    .filter((f) => relative(join(appDir, 'src'), f).replace(/\\/g, '/').startsWith('sync/'))
    .map((f) => ({
      name: relative(syncDir, f).replace(/\\/g, '/'),
      rel: relative(appDir, f),
      code: stripComments(readText(f) || ''),
    }));
  const gap = detectStatusHonestyGap(files);
  if (gap === null) return skip(id, 'No app-owned DropBoxTransport construction in src/sync');
  if (gap === false) return pass(id, 'Sync engine wires the delivery-rejection signal (onPublishResult / markDelivered / publishRejected)');
  return warn(id,
    'Sync engine constructs DropBoxTransport but never wires the delivery-rejection signal — the sync-status indicator can show "Connected" while every publish is silently rejected by relays. Pass the 5th onPublishResult constructor arg into status (exemplar: grocery-list src/sync/index.ts → markDelivered)',
    gap.map((rel) => `${rel}: new DropBoxTransport(…) without onPublishResult/markDelivered/publishRejected wiring in any app-owned sync file`));
};

// ---------- rules: shipped-but-dead modules (ticket qa-canonical-wired-modules) ----------
//
// The module-present-but-never-called defect class hit three times on one app
// (home-maintenance + tend shipped/ship a review prompt and/or tip jar that
// nothing triggers). These two guard it: a module file exists in the tree but no
// screen/App renders or calls it, so it's dead weight the user never sees. WARN.

// The review prompt's trigger became SESSION-based on 2026-07-27 and moved into
// the app shell, so what this rule checks changed shape with it. There is no
// per-app trigger code left to look for: the app's whole contribution is one
// `review={…}` prop on <AppShell>, and the shell does the rest. Accordingly the
// three predicates below are (a) the app opts in, (b) the shell is current, and
// (c) something actually mounts the modal.

// Pure core (self-tested): does an opening <AppShell …> tag carry a `review=`
// prop? Brace-aware because the prop value is an object literal and arrow-
// function props can contain `>` — a naive /<AppShell[^>]*>/ would stop early
// and miss the prop that IS the wiring.
const appShellOpeningTags = (text) => {
  if (typeof text !== 'string') return [];
  const tags = [];
  const re = /<\s*AppShell\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0) break;
    }
    tags.push(text.slice(m.index, i));
  }
  return tags;
};

const reviewPropPassed = (appTexts) =>
  appTexts.some((t) => appShellOpeningTags(t).some((tag) => /\breview\s*=/.test(tag)));

// Pure core (self-tested): does the app's shell actually run the session
// trigger? An app can pass a perfect `review={…}` prop into a STALE AppShell
// that predates the session trigger and silently ignores it — the prop is
// optional, so nothing else would complain.
const sessionStartWired = (shellTexts) =>
  shellTexts.some((t) => typeof t === 'string' && t.includes('recordSessionStart'));

// Pure core (self-tested): is <ReviewModal … /> actually RENDERED somewhere
// outside its own file? A firing trigger with no mount is still a dead prompt —
// it resolves true and nothing appears. Mirrors ruleTipJarWired's render-site
// check. (tend shipped exactly this half-wired shape: module synced, nothing
// calling it and nothing mounting it — defect tend-20260708-1.)
const reviewModalMounted = (otherTexts) =>
  otherTexts.some((t) => typeof t === 'string' && /<\s*ReviewModal\b/.test(t));

// Pure core (self-tested): did the app opt into success-moment presentation?
// `review={{ …, waitForSuccessMoment: true }}` on <AppShell> tells the shell to
// HOLD an eligible prompt until the app calls onSuccessMoment() (2026-10-17).
// Read from App.tsx as a whole, not just the tag: apps commonly hoist the prop
// into a `const REVIEW = {…}` above the component (workout-timer does).
const successMomentDeclared = (appTexts) =>
  appTexts.some((t) => typeof t === 'string' && /\bwaitForSuccessMoment\s*:\s*true\b/.test(t));

// Pure core (self-tested): does anything in the app actually CALL
// onSuccessMoment()? An app that declares waitForSuccessMoment and never calls
// the hook has re-created the pre-2026-07-27 dead prompt — the shell arms every
// eligible session and nothing ever fires it. The module's own definition and
// the shell's subscription are not calls.
const successMomentCalled = (otherTexts) =>
  otherTexts.some((t) => typeof t === 'string' && /(?<!function\s)\bonSuccessMoment\s*\(\s*\)/.test(t));

// PROMOTED WARN→FAIL fleet-wide (2026-07-27). A synced-but-dead engagement
// module (review prompt / tip jar) is a shipped module the user can never see —
// the same defect class as a feature that only works on one platform, and it
// stayed a WARN on tend for weeks precisely because nothing gated it. Per-app
// escape hatch: qa/baseline.json `"engagement/enforce": false` keeps these a
// WARN — reserved for a fresh scaffold that hasn't wired its success moment
// yet. `run-qa.mjs` REFUSES a testflight/production gate while that flag is
// false, so an app can never ship with the gate switched off.
const enforceEngagement = baseline['engagement/enforce'] !== false;
const engagementSev = (id, message, detail) => (enforceEngagement ? fail : warn)(id, message, detail);

const ruleReviewPromptWired = () => {
  const id = 'review-prompt/wired';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  const mod = join(appDir, 'src', 'storage', 'reviewPrompt.ts');
  if (!exists(mod)) return skip(id, 'No src/storage/reviewPrompt.ts (no review prompt module)');
  // The app half: App.tsx is the only place a review= prop belongs (the shell
  // wraps the whole tree). The shell half: the synced AppShell — or App.tsx
  // itself for a pre-shell app that hand-rolls the same wiring.
  const appEntry = [join(appDir, 'App.tsx'), join(appDir, 'App.js')].map((f) => readText(f) || '');
  const shellTexts = [readText(join(appDir, 'src', 'shell', 'AppShell.tsx')) || '', ...appEntry];
  const modal = join(appDir, 'src', 'components', 'ReviewModal.tsx');
  const shellFile = join(appDir, 'src', 'shell', 'AppShell.tsx');
  const others = srcSourceFiles().filter((f) => f !== modal).map((f) => readText(f) || '');
  const missing = [];
  if (!reviewPropPassed(appEntry)) {
    missing.push('no review={…} prop is passed to <AppShell> in App.tsx — the shell never counts a session, so the prompt can never fire');
  }
  if (!sessionStartWired(shellTexts)) {
    missing.push('recordSessionStart is not called from src/shell/AppShell.tsx or App.tsx — the shell is stale (re-sync app-shell), so a review= prop is ignored');
  }
  if (!reviewModalMounted(others)) {
    missing.push('<ReviewModal …/> is never rendered outside its own file — even a firing trigger shows the user nothing');
  }
  const atSuccessMoment = successMomentDeclared(appEntry);
  if (atSuccessMoment) {
    // Opted into success-moment presentation: the shell now HOLDS every
    // eligible prompt for a hook call, so the call site must exist.
    const callers = srcSourceFiles()
      .filter((f) => f !== mod && f !== shellFile)
      .map((f) => readText(f) || '');
    if (!successMomentCalled(callers)) {
      missing.push('waitForSuccessMoment: true is set in App.tsx but nothing in src/** calls onSuccessMoment() — the shell arms every eligible session and nothing ever presents the prompt (the dead-prompt shape, back again). Call it at the app\'s real "done" state, or drop the flag');
    }
  }
  if (missing.length) {
    return engagementSev(id,
      'Review prompt is dead: src/storage/reviewPrompt.ts exists but the module is not wired end to end. Wiring is one prop — pass review={{ appName, iosAppStoreId, androidPackageName }} to <AppShell> (and re-sync app-shell so the shell runs the session trigger and mounts <ReviewModal>), or delete the module',
      missing);
  }
  return pass(id, atSuccessMoment
    ? 'Review prompt is wired end to end (review= prop on <AppShell> + shell calls recordSessionStart + <ReviewModal> mounted) and presents at a success moment (onSuccessMoment() is called)'
    : 'Review prompt is wired end to end (review= prop on <AppShell> + shell calls recordSessionStart + <ReviewModal> mounted)');
};

const ruleTipJarWired = () => {
  const id = 'funding/tip-jar-wired';
  if (surface !== 'rn') return skip(id, 'Not an RN app');
  const sheet = join(appDir, 'src', 'components', 'TipJarSheet.tsx');
  if (!exists(sheet)) return skip(id, 'No src/components/TipJarSheet.tsx (no tip jar)');
  const others = srcSourceFiles().filter((f) => f !== sheet).map((f) => readText(f) || '');
  const renderedElsewhere = others.some((t) => /<\s*TipJarSheet\b/.test(t));
  const onSupportPassed = others.some((t) => /onSupport\s*=\s*\{/.test(t));
  const missing = [];
  if (!renderedElsewhere) missing.push('TipJarSheet.tsx exists but is never rendered (<TipJarSheet …/>) outside its own file — the tip jar is unreachable');
  if (!onSupportPassed) missing.push('no onSupport={…} handler is passed to any footer/row — nothing opens the tip jar');
  if (missing.length) {
    return engagementSev(id, 'Tip jar present but not wired to a trigger — the module ships but the user can never open it (canon § Tip jar)', missing);
  }
  return pass(id, 'Tip jar is rendered and reachable (onSupport wired)');
};

/**
 * Pure core (self-tested). Returns the nightly JS steps that inherit the
 * device half's capture flag.
 *
 * The nightly's macOS job sets `EXPO_PUBLIC_QA_MODE: '1'` at JOB level so the
 * simulator build boots deterministic fixtures — but job env is inherited by
 * every step, and that job also runs the platform-agnostic JS suites. QA_MODE
 * is a real branch in app code (src/qa/qaMode.ts; the shell, the stores and the
 * reminder adapter all short-circuit under it), so the trust core ends up
 * asserting against capture behaviour and the defect-reporter files the
 * difference as a product defect every night. That is exactly what happened to
 * home-maintenance's permission-ask contract (records 20260908-1 / -2): the
 * tests were right, the code was right, only the environment was wrong, and it
 * took a human reading the failure to notice — a phantom-defect generator is
 * worse than no net, because it spends the queue on nothing.
 *
 * So: if a job pins the flag ON, every step in it that runs jest or stryker
 * must pin it OFF for itself.
 */
function detectQaModeLeakIntoJsSteps(workflowText) {
  const leaks = [];
  // Comments are not steps. Split on `- name:` alone, each step chunk carries the
  // comment block written above the NEXT step, so a comment saying "ride jest"
  // flagged an `npm ci` step and a comment quoting `EXPO_PUBLIC_QA_MODE: '0'`
  // cleared it (2026-09-10, tally). Drop whole-line comments before matching
  // anything, so neither the flag nor the clear can come from prose.
  const code = workflowText.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  // Job blocks start at 2-space indent; steps at 6. Split on the step marker so
  // each block carries its own `env:` and `run:`.
  for (const job of code.split(/\n {2}(?=[a-zA-Z][\w-]*:\n)/)) {
    if (!/^\s{4,6}EXPO_PUBLIC_QA_MODE:\s*['"]?1/m.test(job)) continue;
    for (const step of job.split(/\n(?= {6}- name:)/).slice(1)) {
      if (!/\b(?:npx |npm )?(?:jest|stryker)\b/.test(step)) continue;
      if (/EXPO_PUBLIC_QA_MODE:\s*['"]?0/.test(step)) continue;
      const name = (/- name:\s*(.+)/.exec(step)?.[1] || 'unnamed step').trim();
      leaks.push(name);
    }
  }
  return leaks;
}

const ruleNightlyQaModeNotLeaked = () => {
  const id = 'test/nightly-qa-mode-not-leaked';
  const wf = join(appDir, '.github', 'workflows', 'nightly.yml');
  if (!exists(wf)) return skip(id, 'No .github/workflows/nightly.yml');
  const leaks = detectQaModeLeakIntoJsSteps(readText(wf) || '');
  if (leaks.length) {
    return fail(
      id,
      'Nightly JS steps inherit the device half\'s EXPO_PUBLIC_QA_MODE=1, so the unit tests run in capture mode and file phantom defects',
      leaks.map((n) => `${n}: add \`EXPO_PUBLIC_QA_MODE: '0'\` to this step's env`)
    );
  }
  return pass(id, 'Nightly JS steps pin EXPO_PUBLIC_QA_MODE off (unit tests never run in capture mode)');
};

// ---------- rules: the privacy page against the code ----------
//
// WHY. A privacy page was written once and the app kept growing: an update check, a
// QR scanner, relays for sharing. Nobody lied, and the page still ended up wrong.
// So: each thing the code does that a person would want to know (a FACT) must be on
// PRIVACY.md, and no page may promise something a fact rules out.
//
// Facts come only from things that are certain from the code: a setting, or a package
// the app both depends on and uses. A page is judged paragraph by paragraph, so
// "Expo" in one place and "internet address" in another don't add up to a disclosure.
const PRIVACY_FACTS = [
  { key: 'updates', short: 'Expo is contacted at every start, with an ID and maybe an error message', says: 'the app asks Expo for updates each time it starts, with a random ID for this copy of the app, the phone\'s internet address, and the last start-up error if there was one',
    found: ({ config, uses }) => Boolean(config?.updates?.url) && config.updates.enabled !== false && config.updates.checkAutomatically !== 'NEVER' && uses('expo-updates', { imported: false }),
    told: [['Expo', /\bExpo\b/], ['a random ID', /\b(ID|identifier)\b/i], ['the internet address', /internet address|\bIP\b/i], ['the error message', /\b(error|crash)/i]] },
  { key: 'scanner', short: "Google's barcode reader reports to Google", says: 'on Android, scanning a code uses Google\'s barcode reader, which reports to Google how it is working',
    found: ({ code, uses }) => uses('expo-camera') && /barcodeScannerSettings|onBarcodeScanned/.test(code),
    told: [['Google', /\bGoogle\b/], ['scanning', /\b(scan|barcode|QR)/i]] },
  { key: 'relays', short: 'the relays can see internet addresses', says: 'sharing goes through relay servers, which can see the phone\'s internet address',
    found: ({ code }) => /['"`]wss:\/\//.test(code),
    told: [['relays or servers', /\b(relay|server)s?\b/i], ['the internet address', /internet address|\bIP\b/i]] },
  { key: 'export', short: 'the app can save a file', says: 'the app can save a file with the person\'s data in it',
    found: ({ uses }) => uses('expo-sharing'),
    told: [['the exported file', /\b(export|back ?up|save)\w*\b[^.]*\bfile\b|\bfile\b[^.]*\bexport/i]] },
  { key: 'contacts', short: 'the app can read a contact', says: 'the app can read a contact',
    found: ({ uses }) => uses('expo-contacts'),
    told: [['contacts', /\bcontacts?\b/i]] },
  { key: 'tips', short: 'Apple or Google handle tips', says: 'tips are handled by Apple or Google',
    found: ({ uses }) => uses('expo-iap') || uses('react-native-iap'),
    told: [['tips or purchases', /\b(tips?|purchase|payment)\b/i], ['Apple or Google', /\b(Apple|Google)\b/]] },
  { key: 'feedback', short: 'feedback emails arrive with an address and a log', says: 'a feedback email is written for the person, and can carry a log from the app',
    found: ({ code, uses }) => uses('expo-mail-composer') && /attachments\s*:/.test(code),
    told: [['the log in a feedback email', /\blog\b/i], ['feedback', /\b(feedback|bug|email)/i]] },
  { key: 'requests', short: 'it asks a website for something', says: 'the extension asks a website for something',
    found: ({ surface: s, code }) => s === 'chrome-extension' && /\bfetch\s*\(|XMLHttpRequest/.test(code),
    told: [['what it asks for', /\b(fetch|request|ask)(es|s|ed)?\b[^.]*\b(from|YouTube|site|server)/i]] },
];

/** Promises, and the facts that make each one untrue. */
const PRIVACY_PROMISES = [
  { re: /\bno telemetry\b/i, broken: ['updates', 'scanner'] },
  { re: /\bno (crash|error) report(s|ing)\b/i, broken: ['updates'] },
  { re: /\bno install pings?\b/i, broken: ['updates'] },
  { re: /\bno third[- ]party (sharing|services?|SDKs?)\b/i, broken: ['updates', 'scanner', 'relays'] },
  { re: /\bcarr(y|ies) no (information|identifier|ID)\b/i, broken: ['updates'] },
  { re: /\b(makes|there are) no network (requests?|calls?)\b/i, broken: ['updates', 'relays', 'requests'] },
  { re: /\bnothing (ever )?leaves (your|the|this) (phone|device|browser)\b(?! (until|unless))/i, broken: ['updates', 'relays', 'scanner'] },
  { re: /\bnever anything about you\b/i, broken: ['updates', 'relays'] },
  { re: /\bonly (ever )?sees? (scrambled|encrypted)|\bsees? only (scrambled|encrypted|ciphertext)/i, broken: ['relays'] },
  { re: /\bonly leaves? (your|the) (phone|device) when you export\b/i, broken: ['relays'] },
  { re: /\bwe hold nothing\b/i, broken: ['feedback'] },
  { re: /^\s*network: 'None'/m, broken: ['updates', 'relays', 'requests'], says: "network: 'None'" },
];

const privacyParagraphs = (text) => text.split(/\n\s*\n|\n(?=\s*[-*] )/);
/** Facts the page leaves out → ["<fact> (missing: …)"]. Pure. */
const undisclosedFacts = (keys, page) => PRIVACY_FACTS.filter((f) => keys.includes(f.key)).map((f) => {
  const gaps = privacyParagraphs(page).map((p) => f.told.filter(([, re]) => !re.test(p)).map(([n]) => n)).sort((a, b) => a.length - b.length)[0] ?? f.told.map(([n]) => n);
  return gaps.length ? `${f.says} (missing: ${gaps.join(', ')})` : null;
}).filter(Boolean);
/** Promises on one page that the facts rule out. Pure. */
const brokenPromises = (keys, text) => PRIVACY_PROMISES.map((p) => {
  const hit = p.re.exec(text), why = p.broken.find((k) => keys.includes(k));
  return hit && why ? `"${(p.says ?? hit[0]).trim()}", but ${PRIVACY_FACTS.find((f) => f.key === why).short}` : null;
}).filter(Boolean);

function privacyFacts() {
  const files = surface === 'chrome-extension' ? readdirSync(appDir).filter((f) => f.endsWith('.js')).map((f) => join(appDir, f)) : srcSourceFiles();
  const code = files.map((f) => stripComments(readText(f) || '')).join('\n');
  const deps = readJson(join(appDir, 'package.json'))?.dependencies ?? {};
  const uses = (name, { imported = true } = {}) => name in deps && (!imported || new RegExp(`['"]${name}['"/]`).test(code));
  return PRIVACY_FACTS.filter((f) => f.found({ config: readJson(join(appDir, 'app.json'))?.expo, code, uses, surface })).map((f) => f.key);
}

/** Every page that says something about this app: its own, its store text, and the studio site's entry. */
function privacyPages() {
  const studio = process.env.JA_STUDIO_ROOT || join(appDir, '..');
  const pages = ['PRIVACY.md', 'README.md', 'landing/index.html', 'privacy.json'].map((n) => [n, readText(join(appDir, n))]);
  const repo = (process.env.JA_APP_NAME || basename(appDir));
  pages.push(['STORE_LISTING.md', readText(join(appDir, 'STORE_LISTING.md')) ?? readText(join(studio, 'josh-approved-factory', 'app-context', repo, 'STORE_LISTING.md'))]);
  const catalog = readText(join(studio, 'joshapproved-web', 'src', 'data', 'catalog.ts')) ?? '';
  const entry = catalog.split(/\n(?= {4}slug: )/).find((e) => new RegExp(`github: '[^']*/${repo}'`).test(e));
  if (entry) {
    pages.push(['joshapproved.com (catalog.ts)', entry]);
    const slug = /slug: '([^']+)'/.exec(entry)?.[1];
    const faq = readText(join(studio, 'joshapproved-web', 'src', 'data', 'appContent.ts')) ?? '';
    pages.push(['joshapproved.com (appContent.ts)', new RegExp(`\\n {2}'${slug}': \\[\\n([\\s\\S]*?)\\n {2}\\]`).exec(faq)?.[1]]);
  }
  return pages.filter(([, t]) => t);
}

const rulePrivacyFacts = () => {
  const page = readText(join(appDir, 'PRIVACY.md'));
  if (surface === 'unknown' || page == null) return skip('privacy/facts-disclosed', 'No app or no PRIVACY.md here');
  const keys = privacyFacts();
  const missing = undisclosedFacts(keys, page);
  const broken = privacyPages().flatMap(([name, text]) => brokenPromises(keys, text).map((b) => `${name}: ${b}`));
  return [
    missing.length ? fail('privacy/facts-disclosed', 'PRIVACY.md leaves out something the app does', missing) : pass('privacy/facts-disclosed', `PRIVACY.md covers everything the code shows (${keys.join(', ') || 'nothing to disclose'})`),
    broken.length ? fail('privacy/promises-kept', 'A page promises something the app does not keep', broken) : pass('privacy/promises-kept', 'No page promises something the code rules out'),
  ];
};

// ---------- rule: updates/over-the-air-on ----------
//
// WHY. In December 2026 updates over the air were switched off in five apps after a
// question Josh never answered. He wants them kept (2026-12-27): they put a fix on
// people's phones without waiting for a store, and a build that ships with them off
// can only get them back through another store release.
/** What stops this app from receiving an update over the air → string[]. Pure. */
const overTheAirGaps = ({ expo, eas, deps }) => {
  const u = expo?.updates ?? {}, rv = expo?.runtimeVersion;
  return [
    !('expo-updates' in deps) && 'package.json has no expo-updates',
    !u.url && 'app.json has no updates.url',
    u.enabled === false && 'app.json switches updates off (updates.enabled: false)',
    u.checkAutomatically === 'NEVER' && 'app.json never checks (updates.checkAutomatically: NEVER)',
    !eas?.build?.production?.channel && 'eas.json gives the production build no channel',
    // A fixed runtime version sends new code to old builds that may lack the native parts it needs.
    !(rv && typeof rv === 'object' && ['appVersion', 'fingerprint'].includes(rv.policy)) && 'app.json needs runtimeVersion { policy: "appVersion" }, so an update reaches only the version it was made for',
  ].filter(Boolean);
};
const ruleOverTheAirOn = () => {
  const id = 'updates/over-the-air-on';
  const expo = readJson(join(appDir, 'app.json'))?.expo, pkg = readJson(join(appDir, 'package.json'));
  if (!expo || !pkg?.dependencies?.expo) return skip(id, 'Not an Expo app');
  const gaps = overTheAirGaps({ expo, eas: readJson(join(appDir, 'eas.json')), deps: pkg.dependencies });
  if (!gaps.length) return pass(id, 'The app can receive updates over the air');
  // An app that never had them set up and is not in a store yet is told, not stopped.
  return (expo.updates ? fail : warn)(id, 'The app cannot receive updates over the air. Only Josh can decide that', gaps);
};

const CANONICAL_RULES = [
  rulePrivacyFacts,
  ruleOverTheAirOn,
  ruleNightlyQaModeNotLeaked,
  ruleLicense,
  rulePrivacy,
  ruleReadme,
  ruleLeakFilesNotTracked,
  ruleBuildOutputNotTracked,
  ruleNoFingerprintInTracked,
  ruleNoAiTellsInUserFacing,
  ruleNoRetiredVoicePhrases,
  ruleNoFingerprintInCommits,
  ruleFeedbackMailto,
  rulePackageJsonNoAnalytics,
  ruleNoIosOnlyImports,
  ruleNoAlertPrompt,
  ruleListFooterPinned,
  rulePaneFocus,
  ruleOneNativeHandler,
  ruleKeepCuePlayers,
  ruleVoiceControlNameMatch,
  ruleDistinctAccessibleName,
  ruleNoPlatformEarlyReturn,
  ruleEasJsonShape,
  ruleAppearanceToggle,
  ruleAppearanceNotPinned,
  ruleContrastPairing,
  ruleNoFgSubtleAsText,
  ruleNoTruncatedUserContent,
  ruleReducedMotionGuarded,
  ruleLanguageControl,
  ruleLocaleIndependentMatching,
  ruleAppNameSpotlightSafe,
  ruleKeyboardDismissEscape,
  ruleSingleDbConnection,
  ruleModalSafeAreaProvider,
  ruleAbsolutePaneSafeArea,
  ruleEntryScreenAutofocus,
  ruleCreateOnMount,
  ruleScrollformKeyboardAvoidance,
  ruleTouchTargetMin,
  ruleFabFooterClearance,
  ruleEmptyStatePresent,
  ruleDestructiveConfirm,
  ruleMultilineNotes,
  ruleLiveFieldKeepsTyping,
  ruleSavedEntriesEditable,
  ruleCommitDismissesKeyboard,
  ruleSyncStatusHonestyWired,
  ruleReviewPromptWired,
  ruleTipJarWired,
  ruleSplashWordmarkClip,
  ruleTipJarNoGmsGuard,
  ruleNoNonliteralAssetRequire,
  ruleManifestMv3,
  ruleManifestPermissionsTight,
  ruleTestScriptPresent,
  ruleTrustCoreCovered,
  ruleEdgeInsetScreens,
  ruleSandboxJestIgnored,
  ruleSandboxGitignored,
  ruleOverrideEsmVsJest,
  ruleFlowHasAssertions,
  ruleFlowDrift,
  ruleActionsMapped,
  ruleNoHardcodedStrings,
  ruleScreenshotCaptionNoPrice,
  ruleScreenshotSlotOrder,
  ruleDemoFramesValid,
  ruleFileSizeCeiling,
  ruleDepBudget,
];

async function loadAppRules() {
  const p = join(appDir, 'qa', 'rules.mjs');
  if (!exists(p)) return [];
  try {
    const mod = await import(pathToFileURL(p).href);
    const arr = mod.default || mod.rules || [];
    if (!Array.isArray(arr)) {
      console.error(`qa/rules.mjs default export must be an array of rule functions`);
      return [];
    }
    return arr;
  } catch (e) {
    console.error(`Failed to load ${p}: ${e.message}`);
    return [];
  }
}

const COLOR = process.stdout.isTTY && !json;
const c = (code, s) => (COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);
const sym = {
  [PASS]: COLOR ? c(32, '✓') : 'PASS',
  [WARN]: COLOR ? c(33, '⚠') : 'WARN',
  [FAIL]: COLOR ? c(31, '✗') : 'FAIL',
  [SKIP]: COLOR ? c(90, '·') : 'SKIP',
};

// ---------- self-test: prove each new rule's pure core FAILS a known-bad ----------
//
// Canon (gates prove failure): a rule that never fires on the defect it guards is
// theatre. Each UX / wired rule extracts a pure detection core above; here we run
// each against a known-BAD source string (must fire) and a known-GOOD one (must
// not), so a future edit that guts a rule trips the self-test in the chain's
// verify gate. Layout mirrors action-coverage.mjs's in-file runSelfTest().
function runSelfTest() {
  let failed = 0;
  const assert = (cond, msg) => { if (!cond) { failed++; console.error(`  ✗ ${msg}`); } else console.log(`  ✓ ${msg}`); };

  // updates/over-the-air-on (2026-12)
  {
    const good = { expo: { updates: { url: 'https://u.expo.dev/x' }, runtimeVersion: { policy: 'appVersion' } }, eas: { build: { production: { channel: 'production' } } }, deps: { 'expo-updates': '1' } };
    assert(overTheAirGaps(good).length === 0, 'over-the-air-on: a wired app passes');
    assert(overTheAirGaps({ ...good, expo: { ...good.expo, updates: { ...good.expo.updates, enabled: false } } }).length === 1, 'over-the-air-on: switched off is flagged');
    assert(overTheAirGaps({ ...good, expo: { ...good.expo, runtimeVersion: '1.0.0' } }).length === 1, 'over-the-air-on: a fixed runtime version is flagged');
    assert(overTheAirGaps({ ...good, eas: {} }).length === 1, 'over-the-air-on: no channel is flagged');
  }
  // privacy/facts-disclosed + privacy/promises-kept (2026-12)
  {
    const all = PRIVACY_FACTS.map((f) => f.key);
    const honest = "Expo, every time the app starts. Expo gets your internet address and a random ID, and the error message if the app failed to start.";
    assert(undisclosedFacts(['updates'], 'There are no accounts.').length === 1, 'facts-disclosed: an update check the page never mentions is flagged');
    assert(undisclosedFacts(['updates'], honest).length === 0, 'facts-disclosed: a full disclosure clears it');
    assert(/a random ID/.test(undisclosedFacts(['updates'], honest.replace(' and a random ID', ''))[0]), 'facts-disclosed: leaving out the ID is flagged, and named');
    assert(undisclosedFacts(['relays'], 'The relays pass it on.\n\nExpo sees your internet address.').length === 1, 'facts-disclosed: words from two paragraphs do not add up to a disclosure');
    assert(undisclosedFacts([], '').length === 0, 'facts-disclosed: an app that does none of it owes nothing');
    assert(brokenPromises(['updates'], 'There is no telemetry of any kind.').length === 1, 'promises-kept: "no telemetry" with an update check is flagged');
    assert(brokenPromises([], 'There is no telemetry of any kind.').length === 0, 'promises-kept: the same words are fine when nothing breaks them');
    assert(brokenPromises(all, 'No ads, no tracking, no analytics, no accounts. Nothing leaves your device until you send it.').length === 0, 'promises-kept: the studio\'s everyday claims are not flagged');
  }

  // ux/list-footer-pinned (home-maintenance 2026-11-29)
  {
    const holder = "const s = StyleSheet.create({ footerHolder: { marginTop: 'auto' } });";
    assert(detectUnpinnedListFooter(`<FlatList data={d} ListFooterComponent={<View style={s.footerHolder}><FundingFooter /></View>} />\n${holder}`) === true,
      'list-footer-pinned: a funding footer handed to a list with no ListFooterComponentStyle is flagged');
    assert(detectUnpinnedListFooter(`<FlatList ListFooterComponentStyle={s.fill} ListFooterComponent={<FundingFooter />} />`) === false,
      'list-footer-pinned: ListFooterComponentStyle clears it');
    assert(detectUnpinnedListFooter(`<ScrollView><View style={s.footerHolder}><FundingFooter /></View></ScrollView>\n${holder}`) === null,
      'list-footer-pinned: a ScrollView footer is not applicable');
    assert(detectUnpinnedListFooter(`<FlatList ListFooterComponent={<Text>end</Text>} />`) === null,
      'list-footer-pinned: a list footer that is not the support footer is not applicable');
  }

  // test/edge-inset-screens (the 2026-10 workout-timer Sounds card)
  {
    // Built from parts: module-closure.mjs reads literal import lines in this
    // file as real imports.
    const imp = (what, spec) => ['import', what, 'from', `'${spec}';`].join(' ');
    const seeded = [
      `// ${imp('{ auditScreen }', '../edgeInsetAudit')}`,
      `// ${imp('SettingsScreen', '../../screens/SettingsScreen')}`,
      "describe('x', () => { it.todo('Settings'); });",
    ].join('\n');
    assert(edgeInsetAuditedModules(seeded).length === 0, 'edge-inset-screens: the seeded template (imports commented out) renders nothing');
    const authored = [
      imp('React', 'react'),
      imp('{ auditScreen }', '../edgeInsetAudit'),
      imp('SettingsScreen', '../../screens/SettingsScreen'),
      imp('{\n  ReminderSheet,\n}', '../../components/ReminderSheet'),
      imp('{ space }', '../../theme'),
    ].join('\n');
    assert(edgeInsetAuditedModules(authored).join(',') === '../../screens/SettingsScreen,../../components/ReminderSheet',
      'edge-inset-screens: an authored list counts its screen + multi-line component imports, not theme');
    assert(edgeInsetAuditedModules([imp('{ findEdgeInsetViolations }', '../edgeInset'), imp('S', '../../screens/S')].join('\n')).length === 1,
      'edge-inset-screens: a test calling the helper directly (workout-timer shape) counts');
    assert(edgeInsetAuditedModules([imp('S', '../../screens/S'), imp('{ render }', '@testing-library/react-native')].join('\n')).length === 0,
      'edge-inset-screens: an ordinary component test that never runs the audit does not count');
    assert(edgeInsetAuditedModules(`/* ${imp('{ auditScreen }', '../edgeInsetAudit')}\n${imp('S', '../../screens/S')} */`).length === 0,
      'edge-inset-screens: imports inside a block comment do not count');
  }

  // store/slot-order (the 2026-10-17 store-media standard)
  {
    const shot = (id, extra = {}) => ({ id, source: `ios/${id}.png`, caption: 'Short benefit caption', ...extra });
    const card = { id: 'josh-approved', kind: 'card' };
    const good = { ios: [shot('core'), shot('f1'), shot('f2'), card, shot('ax'), shot('dark', { theme: 'dark' })] };
    let r = slotOrderFindings(good);
    assert(r.fails.length === 0 && r.warns.length === 0, 'slot-order: a 6-shot set with the card at slot 4 and dark at slot 6 is clean');
    r = slotOrderFindings({ ios: [shot('core'), card, shot('f1'), shot('f2'), shot('ax')] });
    assert(r.fails.length === 0 && r.warns.length === 2 && /card at slot 2/.test(r.warns.join(' ')),
      'slot-order: the pre-2026-10-17 shape (card at slot 2, 5 shots) warns, never fails');
    r = slotOrderFindings({ ios: [shot('core', { theme: 'dark' }), shot('f1'), shot('f2'), card, shot('ax'), shot('f3')] });
    assert(r.fails.length === 1 && /slot 1 is dark/.test(r.fails[0]), 'slot-order: a dark hero fails');
    r = slotOrderFindings({ ios: [shot('core'), shot('f1'), shot('f2', { theme: 'dark' }), card, shot('ax'), shot('f3')] });
    assert(r.fails.length === 1 && /dark shot at slot 3/.test(r.fails[0]), 'slot-order: a dark shot before slot 5 fails');
    r = slotOrderFindings({ ios: [shot('core', { caption: 'one two three four five six seven eight nine' }), shot('f1'), shot('f2'), card, shot('ax'), shot('f3')] });
    assert(r.fails.length === 0 && r.warns.length === 1 && /9 words/.test(r.warns[0]), 'slot-order: a 9-word caption warns during the rollout (two live apps carry one)');
    r = slotOrderFindings({ ios: Array.from({ length: 11 }, (_, i) => (i === 3 ? card : shot(`s${i}`))) });
    assert(r.fails.length === 1 && /over the store maximum of 10/.test(r.fails[0]), 'slot-order: 11 iOS shots fail (Apple max 10)');
    r = slotOrderFindings({ android: Array.from({ length: 9 }, (_, i) => (i === 3 ? card : shot(`s${i}`))) });
    assert(r.fails.length === 1 && /over the store maximum of 8/.test(r.fails[0]), 'slot-order: 9 Android shots fail (Play max 8)');
    r = slotOrderFindings({ ios: [shot('core'), shot('f1'), card] });
    assert(r.fails.length === 0 && r.warns.length === 1 && /target/.test(r.warns[0]), 'slot-order: a 3-shot set with the card last is at the floor (warn on target only)');
    r = slotOrderFindings({ ios: [shot('core'), card] });
    assert(r.fails.length === 1 && /below the floor/.test(r.fails[0]), 'slot-order: 2 shots fail the floor');
    r = slotOrderFindings({ ios: Array.from({ length: 8 }, (_, i) => (i === 3 ? card : shot(`s${i}`))) });
    assert(r.fails.length === 0 && r.warns.length === 0, 'slot-order: an 8-shot set with the card at slot 4 is clean');
  }

  // repo/leak-files
  assert(detectLeakFiles(['CLAUDE.md', 'src/App.tsx']).length === 1,
    'leak-files: a tracked CLAUDE.md fires');
  assert(detectLeakFiles(['.claude/settings.json']).length === 1,
    'leak-files: anything under .claude/ fires');
  assert(detectLeakFiles(['certs/AuthKey_ABC.p8', 'play-service-account.json']).length === 2,
    'leak-files: credential globs fire');
  assert(detectLeakFiles(['README.md', 'qa/journey.json']).length === 0,
    'leak-files: an ordinary repo passes');

  // repo/build-output-tracked (the known-bad: workout-timer's committed captures)
  assert(detectTrackedBuildOutput(['qa/captures/ios/iphone-17/01-home.png']).length === 1,
    'build-output: a tracked capture PNG fires (the workout-timer shape)');
  assert(detectTrackedBuildOutput(['qa/captures']).length === 1,
    'build-output: the bare qa/captures path fires');
  assert(detectTrackedBuildOutput(['qa/journey.json', 'qa/baseline.json', 'qa/baselines/ios.png']).length === 0,
    'build-output: the tracked QA sources and visual-reg baselines are not build output');
  assert(detectTrackedBuildOutput(['src/qa/captures.ts']).length === 0,
    'build-output: a same-named source path outside qa/captures/ passes');

  // test/sandbox-copies-jest-ignored — the known-bad is grocery-list's real
  // pre-fix package.json (2026-08-11): jest configured, .stryker-tmp/ not ignored,
  // so a crashed mutation sandbox ran as 219 extra suites.
  assert(missingJestSandboxIgnores(['<rootDir>/qa/known-bad/']).some((d) => d.dir === '.stryker-tmp/'),
    'sandbox-jest: a config missing .stryker-tmp/ fires (the grocery-list shape)');
  assert(missingJestSandboxIgnores(undefined).length === SANDBOX_COPY_DIRS.length,
    'sandbox-jest: no modulePathIgnorePatterns at all fires for every sandbox dir');
  assert(missingJestSandboxIgnores(['<rootDir>/qa/known-bad/', '<rootDir>/.stryker-tmp/']).length === 0,
    'sandbox-jest: the canonical synced config passes');

  // repo/sandbox-copies-gitignored
  assert(gitignoreCoversDir('node_modules/\n.stryker-tmp/\n', '.stryker-tmp/'),
    'sandbox-git: a trailing-slash .gitignore entry covers the dir');
  assert(gitignoreCoversDir('/.stryker-tmp\n', '.stryker-tmp/') && gitignoreCoversDir('**/.stryker-tmp/\n', '.stryker-tmp/'),
    'sandbox-git: the anchored and **/ shapes count too');
  assert(!gitignoreCoversDir('node_modules/\nstryker-incremental.json\n', '.stryker-tmp/'),
    'sandbox-git: ignoring the report file is not ignoring the sandbox dir (the real gap)');
  assert(!gitignoreCoversDir('# .stryker-tmp/\n', '.stryker-tmp/'),
    'sandbox-git: a commented-out entry does not count');
  assert(!gitignoreCoversDir('.stryker-tmp/\n!.stryker-tmp/\n', '.stryker-tmp/'),
    'sandbox-git: a later negation un-ignores it');

  // deps/override-esm-vs-jest — the known-bad is home-maintenance's PROVEN
  // 2026-08-25 pairing: the scoped xcode/uuid override that three other apps ship
  // happily, plus the one repo that has a test loading expo/config-plugins.
  const pluginTest = [{ file: 'plugins/__tests__/localeConfig.test.ts', code: "const { withStringsXml } = require('expo/config-plugins');" }];
  const overridden = { jest: {}, overrides: { xcode: { uuid: '^11.1.1' } } };
  assert(overrideEsmTrapProblems({ pkg: overridden, testSources: pluginTest }).length === 1,
    'override-esm: the scoped xcode/uuid override + a config-plugins test fires (the home-maintenance shape)');
  // NB: this fixture carries no import statement on purpose — a literal relative
  // specifier in this file reads as a real import to the module-closure check
  // (scripts/lib/module-closure.mjs) and refuses the whole `qa` sync.
  assert(overrideEsmTrapProblems({ pkg: overridden, testSources: [{ file: 'src/__tests__/trip.test.ts', code: "it('merges a trip', () => expect(mergeTrip([])).toEqual([]));" }] }).length === 0,
    'override-esm: the SAME override with no test loading the chain passes (grocery/packing/workout-timer ship it)');
  assert(overrideEsmTrapProblems({ pkg: { jest: {}, overrides: {} }, testSources: pluginTest }).length === 0,
    'override-esm: the config-plugins test alone passes (home-maintenance today, on uuid@7)');
  assert(overrideEsmTrapProblems({ pkg: { jest: {}, overrides: { uuid: '^11.1.1' } }, testSources: pluginTest }).length === 1,
    'override-esm: a FLAT override is caught too, not just the scoped shape');
  assert(overrideEsmTrapProblems({ pkg: { jest: {}, overrides: { xcode: { uuid: '^7.0.3' } } }, testSources: pluginTest }).length === 0,
    'override-esm: pinning below the ESM major is not a trap');
  assert(overrideEsmTrapProblems({
    pkg: { jest: { transformIgnorePatterns: ['node_modules/(?!((jest-)?react-native|uuid)/)'] }, overrides: { xcode: { uuid: '^11.1.1' } } },
    testSources: pluginTest,
  }).length === 0, 'override-esm: a transformIgnorePatterns allowlist is the deliberate escape (ticket remedy 2)');
  assert(overrideEsmTrapProblems({
    pkg: { jest: { moduleNameMapper: { '^uuid$': 'uuid/dist/index.js' } }, overrides: { xcode: { uuid: '^11.1.1' } } },
    testSources: pluginTest,
  }).length === 0, 'override-esm: a moduleNameMapper pin to the CJS entry escapes too');
  assert(overrideVersionsFor({ a: { b: { xcode: { uuid: '^11.1.1' } } } }, 'uuid').length === 1,
    'override-esm: a nested overrides tree is walked');
  assert(rangeMinMajor('^11.1.1') === 11 && rangeMinMajor('~7.0.3') === 7 && rangeMinMajor('11.1.1') === 11,
    'override-esm: the range major parses for the shapes npm writes');
  assert(rangeMinMajor('*') === null && rangeMinMajor(undefined) === null,
    'override-esm: an unparseable range fails closed (no false fire)');

  // copy/retired-voice-phrases
  assert(detectRetiredVoicePhrases('On-device AI reads the receipt.').length === 1,
    'retired-voice: "on-device" fires (the tally shape that shipped LIVE)');
  assert(detectRetiredVoicePhrases('Everything stays on your device.').length === 1,
    'retired-voice: "on your device" fires');
  assert(detectRetiredVoicePhrases('It runs locally and no servers are involved.').length === 2,
    'retired-voice: "runs locally" + "no servers" both fire');
  assert(detectRetiredVoicePhrases('There are no server round-trips.').length === 0,
    'retired-voice: "no server round-trips" is canon-legal in a Privacy section');
  assert(detectRetiredVoicePhrases('- **No analytics**, no telemetry, no crash reports.').length === 0,
    'retired-voice: granular no-analytics proof bullets are canon-approved, not flagged');
  assert(detectRetiredVoicePhrases('Free on the App Store and Google Play.').length === 1,
    'retired-voice: line-leading "Free" as the cost claim fires');
  assert(detectRetiredVoicePhrases('Every feature is free, with no ads.').length === 1,
    'retired-voice: predicate "is free" as the cost claim fires');
  assert(detectRetiredVoicePhrases('# Free Workout Timer\n\nA timer.', 'Free Workout Timer').length === 0,
    'retired-voice: the app\'s own name is exempt');
  assert(detectRetiredVoicePhrases('It is free and open source, free to use.').length === 0,
    'retired-voice: the compounds canon keeps ("free and open source", "free to use") pass');
  assert(detectRetiredVoicePhrases('Changes pass through free, public infrastructure we do not run.').length === 0,
    'retired-voice: third-party "free, public infrastructure" is not our cost claim');
  assert(detectRetiredVoicePhrases('No paywall. No ads. No tracking. No accounts. Your data stays with you.').length === 0,
    'retired-voice: the canonical wedge itself is clean');

  // copy/retired-voice-phrases — the i18n string modules (workout-timer-20260712-2)
  const i18nSrc = `
// runs locally is fine in a dev comment
/* and in a block comment: on-device */
const freeformNote = 1;
export const es = {
  appTitle: 'Free Workout Timer',
  tagline: "Temporizador",
  greeting: \`Hola \${name}, on-device\`,
};`;
  assert(extractStringLiterals("const a = 'hello';").join() === 'hello',
    'literals: a plain single-quoted string is extracted');
  assert(extractStringLiterals('// runs locally\nconst a = "ok";').join() === 'ok',
    'literals: a line comment is skipped, so a dev note never trips the voice lint');
  assert(extractStringLiterals('/* on-device */ const a = "ok";').join() === 'ok',
    'literals: a block comment is skipped');
  assert(extractStringLiterals('const freeformNote = 1;').length === 0,
    'literals: identifiers are not copy');
  assert(extractStringLiterals('const a = `x ${runsLocally()} y`;').join() === 'x   y',
    'literals: a ${…} interpolation flattens to a space (no phrase stitched across it)');
  assert(extractStringLiterals("const a = 'it\\'s free to use';").join() === "it's free to use",
    'literals: an escaped quote does not end the string');
  assert(detectRetiredVoicePhrases(extractStringLiterals(i18nSrc).join('\n'), 'Workout Timer').length === 2,
    'retired-voice(i18n): the "Free …" locale title + "on-device" in a template fire, comments do not');
  assert(detectRetiredVoicePhrases(extractStringLiterals(i18nSrc).join('\n'), 'Free Workout Timer').length === 1,
    'retired-voice(i18n): before the rename the title was the app\'s own name and was exempt');

  // a11y/distinct-accessible-name
  const site = (component, label, line, tag = 'Pressable') => ({ component, label, line, tag });
  assert(detectDuplicateAccessibleNames([
    site('PersonPicker', "t('common.cancel')", 40),
    site('PersonPicker', "t('common.cancel')", 71),
  ]).length === 1, 'distinct-name: two controls in one component sharing a key fire (the tend picker defect)');
  assert(detectDuplicateAccessibleNames([
    site('PersonPicker', "t('common.cancel')", 40),
    site('PersonPicker', "t('home.searchClear')", 71),
  ]).length === 0, 'distinct-name: giving the clear control its own string is the fix, and passes');
  assert(detectDuplicateAccessibleNames([
    site('DeleteDialog', "t('common.cancel')", 40),
    site('RenameDialog', "t('common.cancel')", 90),
  ]).length === 0, 'distinct-name: one Cancel per dialog in a multi-dialog file is correct — only one is ever on screen');
  assert(detectDuplicateAccessibleNames([
    site('Row', '"Close"', 12), site('Row', '"Close"', 30), site('Row', '"Close"', 44),
  ])[0].lines.join() === '12,30,44',
    'distinct-name: every colliding line is reported, not just the second');
  assert(detectDuplicateAccessibleNames([
    site('Bar', '"Close menu"', 1), site('Bar', '"Close"', 2), site('Bar', '"menu"', 3),
  ]).length === 0, 'distinct-name: labels containing spaces are not confused for one another');
  assert(detectDuplicateAccessibleNames([
    site('usePrompt', "t('common.cancel')", 212),
    site('useConfirm', "t('common.cancel')", 311),
  ]).length === 0,
    'distinct-name: a hook that renders is its own scope — the capitals-only React convention dropped the shell\'s three dialog hooks to module scope and reported one fleet-wide phantom');

  // test/nightly-qa-mode-not-leaked
  const leakyWf = `jobs:
  ios-nightly:
    runs-on: macos-15
    env:
      EXPO_PUBLIC_QA_MODE: '1'
    steps:
      - name: npm ci
        run: npm ci
      - name: Deep jest
        env:
          FUZZ_PROFILE: nightly
        run: npx jest --ci
      - name: Stryker incremental (mutation)
        run: npx stryker run --incremental
      - name: EAS local build (iOS simulator)
        run: eas build --platform ios --local
`;
  assert(detectQaModeLeakIntoJsSteps(leakyWf).length === 2,
    'nightly-qa-mode: both JS steps under a QA_MODE=1 job are flagged (the home-maintenance phantom-defect shape)');
  assert(detectQaModeLeakIntoJsSteps(leakyWf).every((n) => !/EAS local build/.test(n)),
    'nightly-qa-mode: the device step is NOT flagged — it is the one that legitimately wants capture mode');
  assert(detectQaModeLeakIntoJsSteps(
    leakyWf.replace("          FUZZ_PROFILE: nightly", "          EXPO_PUBLIC_QA_MODE: '0'\n          FUZZ_PROFILE: nightly")
  ).length === 1, 'nightly-qa-mode: a step that pins the flag off for itself passes');
  assert(detectQaModeLeakIntoJsSteps(leakyWf.replace("EXPO_PUBLIC_QA_MODE: '1'", "EXPO_PUBLIC_QA_MODE: '0'")).length === 0,
    'nightly-qa-mode: a job that never turns capture mode on has nothing to leak');
  assert(detectQaModeLeakIntoJsSteps(`jobs:
  android-nightly:
    env:
      EXPO_PUBLIC_QA_MODE: '1'
    steps:
      - name: EAS local build (Android APK)
        run: eas build --platform android --local
`).length === 0, 'nightly-qa-mode: a device-only job (no jest/stryker step) is clean');
  assert(detectQaModeLeakIntoJsSteps(leakyWf.replace(
    "      - name: Stryker incremental (mutation)",
    "      # Pin the flag off for unit tests: EXPO_PUBLIC_QA_MODE: '0'\n      - name: Stryker incremental (mutation)"
  )).length === 2, 'nightly-qa-mode: a comment quoting the off-switch (which lands in the step above it) does not clear that leaky step');
  assert(detectQaModeLeakIntoJsSteps(leakyWf.replace(
    "      - name: Deep jest",
    "      # The next steps ride jest and stryker.\n      - name: Deep jest"
  )).every((n) => !/npm ci|Install/.test(n)), 'nightly-qa-mode: a comment mentioning jest does not flag the step above it');

  // ux/touch-target-min
  assert(detectSmallTouchTargets(`<Pressable style={{ height: 32, width: 32 }} onPress={x}/>`).length === 1,
    'touch-target: inline sub-44 size with no hitSlop fires');
  assert(detectSmallTouchTargets(`<Pressable style={{ height: 32 }} hitSlop={8} onPress={x}/>`).length === 0,
    'touch-target: hitSlop on the pressable passes');
  assert(detectSmallTouchTargets(`<Pressable style={{ minHeight: 44 }} onPress={x}/>`).length === 0,
    'touch-target: a 44dp target passes');
  assert(detectSmallTouchTargets(`<Pressable style={{ height: target.min }} onPress={x}/>`).length === 0,
    'touch-target: target.min sizing passes (non-numeric)');
  assert(detectSmallTouchTargets(`const s = StyleSheet.create({ btn: { height: 30 } });\n<Pressable style={s.btn} onPress={x}/>`).length === 1,
    'touch-target: named StyleSheet ref resolved to a sub-44 size fires');
  assert(detectSmallTouchTargets(`<View style={{ height: 20 }}/>`).length === 0,
    'touch-target: a non-pressable View is not measured');
  assert(detectSmallTouchTargets(`const s = StyleSheet.create({ fab: { width: 56, height: 56, shadowOffset: { width: 0, height: 4 } } });\n<Pressable style={s.fab} onPress={x}/>`).length === 0,
    'touch-target: a shadowOffset { width: 0 } on a 56dp FAB is NOT a 0dp target');

  // ux/fab-footer-clearance — the known-bad is packing-list's real pre-fix shape
  // (JSX in the screen, styles in a co-located styles.ts, legacy space.s9 pad).
  const fabBadScreen = `<ScrollView contentContainerStyle={[s.scrollContent, { flexGrow: 1 }]}>`
    + `<FundingFooter onSupport={f}/></ScrollView>`
    + `<Pressable style={({ pressed }) => [s.fab, { bottom: footerHeight + space.s4 }, pressed && s.fabPressed]} onPress={n}/>`;
  const fabBadStyles = `StyleSheet.create({ scrollContent: { paddingHorizontal: space.s6, paddingBottom: space.s9 } })`;
  assert(detectFabFooterClearance(fabBadScreen, fabBadScreen + '\n' + fabBadStyles).length === 1,
    'fab-footer: the packing-list v1.0.7 shape (s9 pad under a lifted FAB) fires');
  assert(/covers 36px/.test(detectFabFooterClearance(fabBadScreen, fabBadScreen + '\n' + fabBadStyles)[0].detail),
    'fab-footer: the hit reports how far the FAB intrudes (64 - (12+16) = 36px)');
  const fabGoodStyles = `StyleSheet.create({ scrollContent: { paddingBottom: space.s5 } })`;
  assert(detectFabFooterClearance(fabBadScreen, fabBadScreen + '\n' + fabGoodStyles).length === 0,
    'fab-footer: the shipped fix (space.s5 pad) passes');
  const fabAtCeiling = `StyleSheet.create({ scrollContent: { paddingBottom: space.s4 + space.s5 } })`;
  assert(detectFabFooterClearance(fabBadScreen, fabBadScreen + '\n' + fabAtCeiling).length === 0,
    'fab-footer: exactly at the ceiling (lift + space.s5) passes — the FAB just touches');
  assert(detectFabFooterClearance(
    `<FlatList contentContainerStyle={s.listContent} ListFooterComponent={<FundingFooter/>}/>`
    + `\nStyleSheet.create({ listContent: { paddingBottom: space.s8 } })`).length === 0,
    'fab-footer: an inline footer with no lifted FAB is not this geometry (grocery-list home)');
  assert(detectFabFooterClearance(
    `<ScrollView contentContainerStyle={s.scrollContent}/>`
    + `\n<Pressable style={[s.fab, { bottom: footerHeight + space.s4 }]}/>`
    + `\nStyleSheet.create({ scrollContent: { paddingBottom: space.s9 } })`).length === 0,
    'fab-footer: a lifted FAB with no FundingFooter is not flagged');
  assert(detectFabFooterClearance(
    `<ScrollView contentContainerStyle={s.scrollContent}><FundingFooter/></ScrollView>`
    + `\n<Pressable style={[s.fab, { bottom: footerHeight + space.s4 }]}/>`
    + `\nStyleSheet.create({ scrollContent: { paddingBottom: computedPad } })`).length === 0,
    'fab-footer: an unresolvable padding expression stays silent, never guesses');
  assert(evalSpaceExpr('space.s4 + space.s5') === 28 && evalSpaceExpr('space.s9') === 64
    && evalSpaceExpr('24') === 24 && evalSpaceExpr('insets.bottom') === null,
    'fab-footer: the spacing evaluator handles tokens, sums and literals, and gives up on anything else');

  // ux/empty-state-present
  assert(detectMissingEmptyState(`<FlatList data={x} renderItem={r}/>`) === true,
    'empty-state: a bare FlatList with no empty surface fires');
  assert(detectMissingEmptyState(`<FlatList data={x} ListEmptyComponent={<EmptyState/>} renderItem={r}/>`) === false,
    'empty-state: ListEmptyComponent passes');
  assert(detectMissingEmptyState(`return items.length === 0 ? <EmptyState/> : <FlatList data={items}/>`) === false,
    'empty-state: a zero-length branch passes');
  assert(detectMissingEmptyState(`<Text>no lists here</Text>`) === null,
    'empty-state: a file with no list is not applicable');

  // ux/destructive-confirm
  assert(Array.isArray(detectUnconfirmedDeletes(`function onTap(){ store.deleteTrip(id); }`)),
    'destructive-confirm: an unguarded store delete fires');
  assert(detectUnconfirmedDeletes(`function onTap(){ Alert.alert('Delete?','',[{text:'Delete',onPress:()=>store.deleteTrip(id)}]); }`) === false,
    'destructive-confirm: a delete inside an Alert.alert passes');
  assert(detectUnconfirmedDeletes(`function onTap(){ removeTrip(id); showUndoToast(); }`) === false,
    'destructive-confirm: a delete with an undo affordance passes');
  assert(detectUnconfirmedDeletes(`useEffect(()=>{ const sub = nav.addListener('x'); return ()=>sub.removeListener(); },[])`) === null,
    'destructive-confirm: removeListener is denylisted (no fire)');
  assert(detectUnconfirmedDeletes(`useEffect(()=>{ const sub = AppState.addEventListener('change', h); return ()=>sub.remove(); },[])`) === null,
    'destructive-confirm: a bare subscription .remove() is NOT a data delete (no fire)');
  assert(detectUnconfirmedDeletes(`<Text>just copy</Text>`) === null,
    'destructive-confirm: no destructive call is not applicable');
  assert(detectUnconfirmedDeletes(`function toggle(){ if(on) removeStaple(name); else addStaple(name); }`) === null,
    'destructive-confirm: a remove with a same-file add counterpart is a reversible toggle (no fire)');
  assert(Array.isArray(detectUnconfirmedDeletes(`function onTap(){ removeStaple(name); }`)),
    'destructive-confirm: a remove with NO add counterpart still fires');
  assert(detectUnconfirmedDeletes(`import { useConfirm } from './Dialogs'; function S(){ const confirm = useConfirm(); return confirm.open({ onConfirm: () => deleteList(id) }); }`) === false,
    'destructive-confirm: a delete guarded by the useConfirm() primitive passes');

  // ux/multiline-notes
  assert(detectSingleLineNotesInputs(`<TextInput value={notes} onChangeText={setNotes} placeholder="Notes"/>`).length === 1,
    'multiline-notes: a single-line notes TextInput fires');
  assert(detectSingleLineNotesInputs(`<TextInput value={taskNotes} onChangeText={setTaskNotes} multiline textAlignVertical="top"/>`).length === 0,
    'multiline-notes: multiline + textAlignVertical prop passes (camelCase binding matched)');
  assert(detectSingleLineNotesInputs(`const s = StyleSheet.create({ notes: { textAlignVertical: 'top', paddingVertical: 10 } });\n<TextInput value={notes} multiline style={s.notes}/>`).length === 0,
    'multiline-notes: textAlignVertical via a resolved named style passes');
  assert(detectSingleLineNotesInputs(`<TextInput value={notes} multiline/>`).length === 1,
    'multiline-notes: multiline without any textAlignVertical fires the softer hit');
  assert(detectSingleLineNotesInputs(`<TextInput value={title} onChangeText={setTitle} placeholder={t('trip.titlePlaceholder')}/>`).length === 0,
    'multiline-notes: a title/single-value field is silent');
  assert(detectSingleLineNotesInputs(`<TextInput value={query} placeholder="Search notes" onChangeText={setQuery}/>`).length === 0,
    'multiline-notes: a search field mentioning notes is silent');
  assert(detectSingleLineNotesInputs(`<TextInput placeholder={t('task.notesPlaceholder')} value={v} onChangeText={c}/>`).length === 1,
    'multiline-notes: an i18n notes key marks the field notes-class');

  // ux/live-field-keeps-typing
  const trimStore = `rename: (id, name) => { mutate(id, (p) => ({ ...p, name: name.trim() })); },`;
  assert(detectLiveTrim(trimStore, `<TextInput onChangeText={(v) => rename(p.id, v)}/>`).length === 1,
    'live-trim: a trimming action called from onChangeText fires (the shipped Relationships bug)');
  assert(detectLiveTrim(trimStore, `<PersonTextSheet onChange={(v) => rename(p.id, v)}/>`).length === 1,
    'live-trim: the same through a wrapper component\'s onChange fires');
  assert(detectLiveTrim(trimStore, `<Pressable onPress={() => rename(p.id, draft)}/>`).length === 0,
    'live-trim: trimming on an explicit save passes');
  assert(detectLiveTrim(`rename: (id, name) => { if (!name.trim()) return; save(id, name); },`, `<TextInput onChangeText={(v) => rename(p.id, v)}/>`).length === 0,
    'live-trim: a blank guard that stores the raw text passes');

  // ux/saved-entries-editable
  assert(detectUneditableEntries(`  addPreference: (id, t) => void;\n  removePreference: (id) => void;`)[0]?.missing.join() === 'edit',
    'editable: add + remove with no edit fires');
  assert(detectUneditableEntries(`  addItem: (t) => void;\n  updateItem: (id) => void;\n  deleteItem: (id) => void;`).length === 0,
    'editable: add + update + delete passes');
  assert(detectUneditableEntries(`  addItem: (t) => void;\n  setItemNote: (id) => void;\n  removeItems: (ids) => void;`).length === 0,
    'editable: loosely matching nouns pass');
  assert(detectUneditableEntries(`  addStaple: (t) => void;\n  isStaple: (t) => boolean;\n  removeStaple: (t) => void;\n  addFromLibrary: (x) => void;`).length === 0,
    'editable: on/off membership and bulk seeding are not entries');

  // ux/commit-dismisses-keyboard
  const logForm = `const onLog = () => { log(note); setNote(''); };\n<TextInput value={note} onChangeText={setNote} multiline/>`;
  assert(detectKeyboardLeftUp(logForm).length === 1, 'keyboard: clearing a field on commit with no dismiss fires');
  assert(detectKeyboardLeftUp(logForm.replace(`setNote('');`, `setNote(''); Keyboard.dismiss();`)).length === 0,
    'keyboard: the same with a dismiss passes');
  assert(detectKeyboardLeftUp(`<TextInput value={text} submitBehavior="submit"/>; setText('');`).length === 0,
    'keyboard: deliberate rapid-fire entry passes');
  assert(detectKeyboardLeftUp(`<TextInput value={query}/><X onPress={() => setQuery('')}/>`).length === 0,
    'keyboard: clearing a search box is not a commit');

  // sync/status-honesty-wired
  assert(Array.isArray(detectStatusHonestyGap([
    { name: 'engine.ts', rel: 'src/sync/engine.ts', code: 'const t = new DropBoxTransport(a, b, c, d);' },
    { name: 'transport.ts', rel: 'src/sync/transport.ts', code: 'onPublishResult publishRejected' },
    { name: 'status.ts', rel: 'src/sync/status.ts', code: 'publishRejected: false' },
  ])),
    'status-honesty: a constructor with no app-owned rejection wiring fires (template files do not count)');
  assert(detectStatusHonestyGap([
    { name: 'index.ts', rel: 'src/sync/index.ts', code: 'new DropBoxTransport(a, b, c, d, onPublishResult); markDelivered(secret, delivered);' },
  ]) === false,
    'status-honesty: wiring onPublishResult in the constructing file passes');
  assert(detectStatusHonestyGap([
    { name: 'transport.ts', rel: 'src/sync/transport.ts', code: 'export class DropBoxTransport { constructor() { new DropBoxTransport(x); } }' },
  ]) === null,
    'status-honesty: template-only src/sync (no app-owned constructor) is not applicable');

  // rn/keyboard-dismiss-escape (promoted to FAIL)
  assert(keyboardTrapped(`<TextInput blurOnSubmit={false} onSubmitEditing={s}/>`) === true,
    'keyboard-trap: persistent keyboard with no escape fires');
  assert(keyboardTrapped(`<TextInput blurOnSubmit={false} onSubmitEditing={()=>{ if(!v){Keyboard.dismiss();return;} add(v); }}/>`) === false,
    'keyboard-trap: a Keyboard.dismiss() escape passes');

  // review-prompt/wired (session-based trigger, shell-owned — 2026-07-27)
  //
  // The opt-in half: one `review=` prop on <AppShell> is the app's ENTIRE
  // contribution, so the tag parse has to be right or the gate reads a wired
  // app as dead (and vice versa).
  assert(reviewPropPassed([`<AppShell ready={r} review={{ appName: 'Tend', iosAppStoreId: '1', androidPackageName: 'x' }}>`]) === true,
    'review-prompt/wired: a review={{…}} prop on <AppShell> is detected → opted in');
  assert(reviewPropPassed([`<AppShell\n  ready={r}\n  navigationRef={ref}\n  review={{\n    appName: 'Tend',\n  }}\n>`]) === true,
    'review-prompt/wired: a multi-line <AppShell> tag still yields the review prop');
  assert(reviewPropPassed([`<AppShell ready={r} onReady={() => a > b} review={{ appName: 'T' }}>`]) === true,
    'review-prompt/wired: a `>` inside a brace-wrapped prop does not end the tag early');
  assert(reviewPropPassed([`<AppShell ready={fontsLoaded && hydrated}>`]) === false,
    'review-prompt/wired: an <AppShell> with no review prop → dead (the shape the per-app rollout must fix)');
  assert(reviewPropPassed([`// review= is documented here but never passed\nconst x = 1;`]) === false,
    'review-prompt/wired: a bare review= outside an <AppShell> tag is not wiring');
  // The shell half — a stale AppShell silently ignores the optional prop.
  assert(sessionStartWired([`recordSessionStart().then((s) => setShow(s));`]) === true,
    'review-prompt/wired: a shell calling recordSessionStart → current');
  assert(sessionStartWired([`const [splashDone, setSplashDone] = useState(false);`]) === false,
    'review-prompt/wired: a shell that never calls recordSessionStart → stale (prop ignored)');
  // The mount half — a firing trigger with no <ReviewModal> shows the user
  // nothing, which is how tend shipped a synced-but-invisible prompt.
  assert(reviewModalMounted([`const x = 1;`, `<ReviewModal visible={v} onDismiss={d} appName="Tend"/>`]) === true,
    'review-prompt/wired: a <ReviewModal> render site is detected → mounted');
  assert(reviewModalMounted([`import ReviewModal from '../components/ReviewModal';`, `const x = 1;`]) === false,
    'review-prompt/wired: an import with no render site → NOT mounted (dead)');
  assert(reviewModalMounted([`recordSessionStart().then((s) => setShow(s));`]) === false,
    'review-prompt/wired: a trigger call with no mount is still dead (the known-bad tend shape)');
  assert(reviewModalMounted([`<ReviewModalRow/>`]) === false,
    'review-prompt/wired: a same-prefix component (<ReviewModalRow>) is not a mount');
  // The success-moment half (2026-10-17) — declared in App.tsx, it must be
  // called somewhere, or the shell holds every eligible prompt forever.
  assert(successMomentDeclared([`<AppShell ready={r} review={{ appName: 'W', iosAppStoreId: '1', androidPackageName: 'x', waitForSuccessMoment: true }}>`]) === true,
    'review-prompt/wired: waitForSuccessMoment: true inside the review prop is detected → success-moment presentation');
  assert(successMomentDeclared([`const REVIEW = {\n  appName: 'W',\n  waitForSuccessMoment: true,\n};\n<AppShell ready={r} review={REVIEW}>`]) === true,
    'review-prompt/wired: the flag is found on a hoisted review constant too (the workout-timer shape)');
  assert(successMomentDeclared([`<AppShell ready={r} review={{ appName: 'W', iosAppStoreId: '1', androidPackageName: 'x' }}>`]) === false,
    'review-prompt/wired: a review prop without the flag → post-splash presentation (no call site required)');
  assert(successMomentDeclared([`// waitForSuccessMoment: false — this app has no done state`]) === false,
    'review-prompt/wired: an explicit false is not a declaration');
  assert(successMomentCalled([`const done = () => { playComplete(); onSuccessMoment(); };`]) === true,
    'review-prompt/wired: a bare onSuccessMoment() call is a call site');
  assert(successMomentCalled([`import { onSuccessMoment } from '../storage/reviewPrompt';`]) === false,
    'review-prompt/wired: an import alone is not a call site');
  assert(successMomentCalled([`export function onSuccessMoment(): void { listener?.(); }`]) === false,
    'review-prompt/wired: the module\'s own definition is not a call site');

  // theme/appearance-not-pinned — the known-bad is workout-timer's real pre-fix
  // app.json: a perfect JS appearance chain under a native pin that overrode it.
  assert(appearancePinProblems({ hasToggle: true, root: 'light' }).length === 1,
    'appearance-not-pinned: the shipped workout-timer pin ("light" + a control) fires');
  assert(appearancePinProblems({ hasToggle: true, root: 'automatic' }).length === 0,
    'appearance-not-pinned: "automatic" passes');
  assert(appearancePinProblems({ hasToggle: true, root: 'automatic', ios: 'dark' }).length === 1,
    'appearance-not-pinned: a per-platform pin under an automatic root still fires');
  assert(appearancePinProblems({ hasToggle: true }).length === 1,
    'appearance-not-pinned: an ABSENT key fires too — prebuild resolves it to Light, so deleting the line is not a fix');
  assert(appearancePinProblems({ hasToggle: false, root: 'light' }).length === 0,
    'appearance-not-pinned: an app with no in-app control may legitimately pin (nothing to override)');

  // rn/single-db-connection — one app, one SQLite handle. The known-bad is a
  // domain store that opens its own connection to the same file.
  assert(secondDbConnectionHits([{ rel: 'src/store/db.ts', code: `const db = await SQLite.openDatabaseAsync('app.db');` }]).length === 1,
    'single-db-connection: a domain store opening its own connection fires (the packing-list first-launch race)');
  assert(secondDbConnectionHits([{ rel: 'src/storage/kv.ts', code: `const db = await SQLite.openDatabaseAsync('app.db');` }]).length === 0,
    'single-db-connection: the shell storage layer IS the owner — never flagged');
  assert(secondDbConnectionHits([{ rel: 'src/store/db.ts', code: `const db = openDatabaseSync('app.db');` }]).length === 1,
    'single-db-connection: a bare openDatabaseSync import call fires too');
  assert(secondDbConnectionHits([{ rel: 'src/store/__tests__/db.test.ts', code: `SQLite.openDatabaseAsync(':memory:');` }]).length === 0,
    'single-db-connection: a test opening an in-memory db is not a second app connection');
  assert(secondDbConnectionHits([{ rel: 'src/store/db.ts', code: `const db = await getDb();` }]).length === 0,
    'single-db-connection: taking the handle from getDb() passes (the fix shape)');

  // funding/tip-jar-wired regexes (cross-file predicates)
  assert(/<\s*TipJarSheet\b/.test(`<TipJarSheet visible={open}/>`) === true,
    'tip-jar/wired: a render site is detected');
  assert(/onSupport\s*=\s*\{/.test(`<FundingFooter onSupport={openTipJar}/>`) === true,
    'tip-jar/wired: an onSupport handler pass is detected');

  // rn/no-nonliteral-require (Metro bundles only static-literal require targets)
  assert(detectNonLiteralRequires(`const p = getPath(); const f = require(p);`).length === 1,
    'nonliteral-require: require(variable) fires');
  assert(detectNonLiteralRequires(`source={require('../../assets/splash-icon.png')}`).length === 0,
    'nonliteral-require: a string-literal asset require passes');
  assert(detectNonLiteralRequires('const f = require(`../assets/${name}.png`);').length === 1,
    'nonliteral-require: an interpolated template require fires');
  assert(detectNonLiteralRequires('const f = require(`../assets/logo.png`);').length === 0,
    'nonliteral-require: a static template-literal require passes');
  assert(detectNonLiteralRequires(`// package ROOT — never require(variable), Metro rejects it`).length === 0,
    'nonliteral-require: a mention inside a line comment does not fire');
  assert(detectNonLiteralRequires(`/**\n * a dynamic require(variable) does not bundle\n */`).length === 0,
    'nonliteral-require: a mention inside a block comment does not fire');
  assert(detectNonLiteralRequires(`const m = require('react-native' + suffix);`).length === 1,
    'nonliteral-require: a string-concatenation require fires');

  // rn/eas-json-shape — on-disk credential keys (Android vault-only, L18)
  assert(detectOnDiskSubmitCredentials({ android: { track: 'internal', serviceAccountKeyPath: './play-key.json' } }).length === 1,
    'eas-credentials: an on-disk android serviceAccountKeyPath fires (the 2026-07-17 release-train stranding)');
  assert(detectOnDiskSubmitCredentials({ android: { track: 'internal', serviceAccountKeyBase64: 'abc=' } }).length === 1,
    'eas-credentials: an inline android serviceAccountKeyBase64 fires');
  assert(detectOnDiskSubmitCredentials({ ios: { ascAppId: '123', ascApiKeyPath: './key.p8' } }).length === 1,
    'eas-credentials: an on-disk ios ascApiKeyPath still fires');
  assert(detectOnDiskSubmitCredentials({ ios: { ascAppId: '123' }, android: { track: 'internal' } }).length === 0,
    'eas-credentials: vault-only submit config (ascAppId + track, no key material) passes');
  assert(detectOnDiskSubmitCredentials(undefined).length === 0,
    'eas-credentials: a missing submit.production block yields no credential issues');

  // i18n/locale-independent-matching (pure core; the grocery-list categoriser defect)
  const PREFIX_BAD = `import { t } from '../i18n';
const CATEGORY_KEYWORDS = [
  { category: 'Produce', keywords: ['apple', 'banana', 'orange', 'lemon', 'grape', 'berry'] },
];
export function inferCategory(name) {
  const n = name.trim().toLowerCase();
  for (const { category, keywords } of CATEGORY_KEYWORDS) {
    if (keywords.some((k) => n.includes(k))) return category;
  }
  return 'Other';
}`;
  assert(localeBlindMatching(PREFIX_BAD) === true,
    'locale-matching: English keyword table matched against normalised input fires (the grocery-list defect)');
  assert(localeBlindMatching(PREFIX_BAD.replace('CATEGORY_KEYWORDS = [', 'KEYWORDS_BY_LOCALE = [')) === false,
    'locale-matching: a locale-aware table (KEYWORDS_BY_LOCALE) passes');
  assert(localeBlindMatching(`const IDS = ['a1', 'b2']; if (input.toLowerCase().includes(x)) {}`) === null,
    'locale-matching: no ≥5-entry word table is not applicable');
  assert(localeBlindMatching(`const WORDS = ['apple', 'banana', 'orange', 'lemon', 'grape'];`) === null,
    'locale-matching: a word table with no input matching is not applicable');
  assert(localeBlindMatching(`const ORDER = ['Produce', 'Bakery', 'Frozen', 'Pantry', 'Snacks', 'Beverages']; sort(a.toLowerCase()); x.includes(y);`) === null,
    'locale-matching: capitalized display-name arrays do not count as a word table');

  // rn/absolute-pane-safe-area
  const PANE_BAD = `
    import { ScreenHeader } from './ScreenHeader';
    export function Pane({ title }) {
      return <Animated.View style={s.pane}><ScreenHeader title={title} /></Animated.View>;
    }
    const s = StyleSheet.create({ pane: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.bg } });`;
  assert(absolutePaneMissesInsets(PANE_BAD) === true,
    'absolute-pane: a full-cover absolute pane rendering ScreenHeader with no insets fires (the tend drill-down defect)');
  assert(absolutePaneMissesInsets(PANE_BAD.replace('const s =', 'const insets = useSafeAreaInsets();\nconst s =')) === false,
    'absolute-pane: the same pane passes once it reads useSafeAreaInsets()');
  assert(absolutePaneMissesInsets(PANE_BAD.replace('style={s.pane}', 'style={StyleSheet.absoluteFill}')) === true,
    'absolute-pane: StyleSheet.absoluteFill counts as a full cover');
  assert(absolutePaneMissesInsets(`<View style={s.scrim}/>;\nconst s = StyleSheet.create({ scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } });`) === false,
    'absolute-pane: a full-cover scrim with no header chrome is not flagged');
  assert(absolutePaneMissesInsets(`import { ScreenHeader } from './ScreenHeader';\nconst s = StyleSheet.create({ badge: { position: 'absolute', top: 0, right: 0 } });`) === false,
    'absolute-pane: a corner-pinned badge (not full cover) is not flagged');
  assert(absolutePaneMissesInsets(`import { SafeAreaView } from 'react-native-safe-area-context';\nimport { ScreenHeader } from './ScreenHeader';\n<SafeAreaView><ScreenHeader/></SafeAreaView>;\nconst s = StyleSheet.create({ pane: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } });`) === false,
    'absolute-pane: a screen that already consumes safe area is not flagged');
  assert(absolutePaneMissesInsets(`import { ScreenHeader } from './ScreenHeader';\nconst s = StyleSheet.create({ row: { position: 'absolute', top: 0 }, other: { left: 0, right: 0, bottom: 0 } });`) === false,
    'absolute-pane: edges spread across sibling style objects do not count as a full cover');

  console.log(failed ? `\nqa-canonical self-test FAILED (${failed})` : '\nqa-canonical self-test PASSED');
  process.exit(failed ? 1 : 0);
}

// ---------- meta-rule: every published accessibility claim is backed by a green gate ----------
//
// THE POINT OF ALL THE RULES ABOVE. Apple's Accessibility Nutrition Labels are
// self-declared, so for a year they were whatever a config file said, checked by
// nobody: on 2026-08-09 five apps were publishing a Larger Text claim that no
// gate had checked (React Native scales a numeric lineHeight with the OS text
// size on its own, so the line-height alarm raised then was wrong), and packing-list
// published Voice Control over its own open defect. An accessibility claim is
// the one kind of marketing copy a person can be genuinely harmed by trusting.
//
// So the claim is not prose any more — it is the output of a gate. Each Apple
// feature maps to the rule(s) that mechanically prove it, and claiming a feature
// whose rules are not green fails here. The remedy is always one of two honest
// moves: fix the app, or turn the claim off in <app>/privacy.json.
//
// Rollout: WARN until an app sets `"a11y/enforce": true` in qa/baseline.json,
// then FAIL. Features with no mechanical gate yet are reported as such rather
// than silently counted as proven — an unmeasured claim is exactly the thing
// this rule exists to stop.
const A11Y_CLAIM_GATES = {
  supportsVoiceover: ['a11y/pane-focus'],
  supportsVoiceControl: ['a11y/voice-control-name-match'],
  supportsLargerText: ['a11y/no-truncated-user-content'],
  supportsSufficientContrast: ['theme/contrast-pairing', 'theme/no-fgSubtle-as-text'],
  supportsDifferentiateWithoutColorAlone: [],
  supportsReducedMotion: ['a11y/reduced-motion-guarded'],
  supportsDarkInterface: ['theme/appearance-toggle', 'theme/contrast-pairing'],
  supportsCaptions: [],
  supportsAudioDescriptions: [],
};

const A11Y_CLAIM_LABELS = {
  supportsVoiceover: 'VoiceOver',
  supportsVoiceControl: 'Voice Control',
  supportsLargerText: 'Larger Text',
  supportsSufficientContrast: 'Sufficient Contrast',
  supportsDifferentiateWithoutColorAlone: 'Differentiate Without Color Alone',
  supportsReducedMotion: 'Reduced Motion',
  supportsDarkInterface: 'Dark Interface',
  supportsCaptions: 'Captions',
  supportsAudioDescriptions: 'Audio Descriptions',
};

/**
 * The accessibility features this app publishes: the canonical studio config
 * deep-merged with the app's own privacy.json override — the SAME resolution
 * push-privacy-forms.mjs uses to decide what to send Apple, so the gate and the
 * store can never disagree. Returns null when the canonical config isn't
 * reachable (a detached checkout), so the rule skips rather than inventing a
 * verdict from half the inputs.
 */
function claimedA11yFeatures() {
  const canonical = readJson(join(appDir, '..', 'josh-approved-factory', 'templates', 'privacy', 'privacy-declarations.json'));
  if (!canonical) return null;
  const override = readJson(join(appDir, 'privacy.json'));
  const merged = { ...(canonical?.apple?.accessibility || {}), ...(override?.apple?.accessibility || {}) };
  return Object.keys(A11Y_CLAIM_GATES).filter((k) => merged[k] === true);
}

function ruleA11yClaimsBacked(results) {
  const id = 'a11y/claims-backed';
  if (surface !== 'rn') return skip(id, 'Not a React Native app');
  if (ruleSkipsAll(id)) return skip(id, `Disabled via qa/baseline.json "${id}/skip"`);
  const claimed = claimedA11yFeatures();
  if (claimed === null) return skip(id, 'Canonical privacy-declarations.json not reachable from this checkout');
  if (!claimed.length) return skip(id, 'No accessibility features claimed for this app');
  const enforce = baseline['a11y/enforce'] === true;
  const byId = new Map(results.map((r) => [r.id, r]));

  const unproven = [];
  const ungated = [];
  for (const feature of claimed) {
    const gates = A11Y_CLAIM_GATES[feature] || [];
    if (!gates.length) { ungated.push(A11Y_CLAIM_LABELS[feature]); continue; }
    const bad = gates.filter((g) => {
      const r = byId.get(g);
      // No result at all, or anything short of PASS/SKIP, leaves the claim unproven.
      return !r || (r.severity !== PASS && r.severity !== SKIP);
    });
    if (bad.length) unproven.push(`${A11Y_CLAIM_LABELS[feature]} — gate${bad.length > 1 ? 's' : ''} not green: ${bad.join(', ')}`);
  }

  const detail = [...unproven];
  if (ungated.length) {
    detail.push(`no mechanical gate yet — proof is the written line in STORE_LISTING.md, itself enforced by qa-store-submission's apple/a11y-published-unproven + apple/a11y-overclaim: ${ungated.join(', ')}`);
  }
  if (unproven.length) {
    const msg = 'An accessibility feature is published to the App Store while the gate that proves it is not green (canon § Accessibility). Either fix the app or set the feature false in this app\'s privacy.json — an accessibility claim is the one kind of copy a person can be harmed by trusting.';
    return enforce ? fail(id, msg, detail) : warn(id, msg, detail);
  }
  // An UNGATED claim is not an unproven one — it is carried by a written proof
  // line that a different gate already enforces. Treating it as a warning here
  // would make this rule permanently yellow and therefore permanently ignored,
  // which is how the original claims went unchecked for a year.
  if (ungated.length) {
    return pass(id, `All ${claimed.length} published accessibility claims are backed — ${claimed.length - ungated.length} by a green gate, ${ungated.length} by a written proof line`, detail);
  }
  return pass(id, `All ${claimed.length} published accessibility claims are backed by green gates`);
}

(async () => {
  if (flags.has('--self-test')) { runSelfTest(); return; }
  const appRules = await loadAppRules();
  const allRules = [...CANONICAL_RULES, ...appRules];
  const results = [];
  for (const fn of allRules) {
    try {
      const out = await fn({ appDir, surface });
      if (Array.isArray(out)) results.push(...out);
      else if (out) results.push(out);
    } catch (e) {
      results.push(fail(`internal/${fn.name || 'rule'}`, `Rule threw: ${e.message}`));
    }
  }
  // Meta-rule LAST — it reads the other rules' verdicts, so it cannot be one of them.
  try {
    const claimResult = ruleA11yClaimsBacked(results);
    if (claimResult) results.push(claimResult);
  } catch (e) {
    results.push(fail('a11y/claims-backed', `Rule threw: ${e.message}`));
  }

  if (json) {
    const summary = results.reduce((acc, r) => ((acc[r.severity] = (acc[r.severity] || 0) + 1), acc), {});
    process.stdout.write(JSON.stringify({ appDir, surface, summary, results }, null, 2) + '\n');
  } else {
    if (!quiet) {
      console.log(`QA · ${relative(process.cwd(), appDir) || '.'} · surface=${surface}`);
      console.log('');
    }
    for (const r of results) {
      if (quiet && r.severity !== FAIL) continue;
      const line = `${sym[r.severity]} ${r.id}  ${r.message}`;
      console.log(line);
      if (r.detail) {
        const items = Array.isArray(r.detail) ? r.detail : [String(r.detail)];
        for (const i of items) console.log(`    ${c(90, '↳')} ${i}`);
      }
    }
    const counts = results.reduce((acc, r) => ((acc[r.severity] = (acc[r.severity] || 0) + 1), acc), {});
    console.log('');
    console.log(`${results.length} checks · ${counts[FAIL] || 0} fail · ${counts[WARN] || 0} warn · ${counts[PASS] || 0} pass · ${counts[SKIP] || 0} skip`);
  }

  process.exit(results.some((r) => r.severity === FAIL) ? 1 : 0);
})();
