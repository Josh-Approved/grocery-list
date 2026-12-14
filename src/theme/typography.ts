/**
 * Josh Approved typography system.
 *
 * Components reference roles, never raw font family names. If we swap families
 * later, only this file changes.
 */

export const fontFamilies = {
  'IBMPlexSans-Regular': 'IBMPlexSans-Regular',
  'IBMPlexSans-Medium': 'IBMPlexSans-Medium',
  'IBMPlexSans-SemiBold': 'IBMPlexSans-SemiBold',
  'IBMPlexMono-Regular': 'IBMPlexMono-Regular',
  'IBMPlexMono-Medium': 'IBMPlexMono-Medium',
} as const;

export type FontFamily = keyof typeof fontFamilies;

export const typography = {
  body: fontFamilies['IBMPlexSans-Regular'],
  bodyEmphasis: fontFamilies['IBMPlexSans-Medium'],
  heading: fontFamilies['IBMPlexSans-SemiBold'],
  mono: fontFamilies['IBMPlexMono-Regular'],
  monoEmphasis: fontFamilies['IBMPlexMono-Medium'],
} as const;

export type TypographyRole = keyof typeof typography;

/**
 * Weight-named family aliases. Prefer `typography` roles in app code; this
 * map exists for shared components (canonical ReviewModal, Credits) that
 * think in "sans / sans-semibold / mono" rather than role names.
 */
export const fontFamily = {
  sans: fontFamilies['IBMPlexSans-Regular'],
  sansMedium: fontFamilies['IBMPlexSans-Medium'],
  sansSemibold: fontFamilies['IBMPlexSans-SemiBold'],
  mono: fontFamilies['IBMPlexMono-Regular'],
  monoMedium: fontFamilies['IBMPlexMono-Medium'],
} as const;

/**
 * Type scale — { fontSize, lineHeight } pairs spread into a Text style.
 * Covers the steps shared components need (xs..md). App screens may still
 * inline sizes; this is the shared-component contract.
 *
 * Both `fontSize` and `lineHeight` are literal point values. RN's Text scales
 * both by the OS accessibility font scale on its own (`allowFontScaling`
 * defaults true), so nothing here multiplies by `PixelRatio.getFontScale()`:
 * doing so scaled the leading twice and spread lines far apart at large
 * Dynamic Type sizes. Each step is still read through a plain getter so
 * `...type.md` keeps working unchanged everywhere it's spread into a style
 * object.
 */
const typeBase = {
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 14, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 22 },
  md: { fontSize: 20, lineHeight: 28 },
  // Added 2026-08-09. The scale stopped at `md`, so every heading, numeric
  // readout and oversized display string in the fleet — 18/22/24/26/28/32/44pt
  // — was hand-rolled with its own literal lineHeight. A scale that
  // doesn't reach the sizes apps actually use isn't a scale, it's a suggestion:
  // 64 call sites went around it. These cover the real inventory.
  lg: { fontSize: 24, lineHeight: 30 },
  xl: { fontSize: 28, lineHeight: 34 },
  display: { fontSize: 32, lineHeight: 38 },
  hero: { fontSize: 44, lineHeight: 52 },
} as const;

function scaledStep(step: keyof typeof typeBase) {
  const { fontSize, lineHeight } = typeBase[step];
  return { fontSize, lineHeight };
}

/**
 * Returns its input unchanged.
 *
 * React Native already scales a numeric lineHeight with the OS text size on
 * both platforms: iOS multiplies it by the effective font size multiplier
 * (`RCTAttributedTextUtils.mm`, `textAttributes.lineHeight *
 * RCTEffectiveFontSizeMultiplierFromTextAttributes(...)`), Android converts it
 * from SP (`TextAttributes.kt` `effectiveLineHeight`,
 * `PixelUtil.toPixelFromSP(lineHeight, …)` when `allowFontScaling`). This
 * function is kept only so existing call sites compile; new code writes a
 * plain number.
 */
export function scaledLineHeight(px: number): number {
  return px;
}

export const type = {
  get xs() {
    return scaledStep('xs');
  },
  get sm() {
    return scaledStep('sm');
  },
  get base() {
    return scaledStep('base');
  },
  get md() {
    return scaledStep('md');
  },
  get lg() {
    return scaledStep('lg');
  },
  get xl() {
    return scaledStep('xl');
  },
  get display() {
    return scaledStep('display');
  },
  get hero() {
    return scaledStep('hero');
  },
};

export type TypeStep = keyof typeof typeBase;

/**
 * Letter-spacing scale, in React Native points (RN has no `em`). Approximates
 * the canonical em tracking from colors_and_type.css: tight ≈ -0.02em,
 * wide ≈ +0.02em, mark ≈ -0.03em. `wide` is the uppercase-label value apps
 * already use inline (0.5).
 */
export const tracking = {
  tight: -0.3,
  normal: 0,
  wide: 0.5,
  mark: -0.5,
} as const;

export type Tracking = keyof typeof tracking;
