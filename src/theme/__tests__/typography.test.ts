/**
 * Dynamic Type regression guard for the shared type scale.
 *
 * Synced verbatim into each app at src/theme/__tests__/typography.test.ts by
 * `sync.mjs design-system-native`. Edit the canonical file in
 * josh-approved-factory/templates/design-system/__tests__/, not per app.
 *
 * React Native scales both `fontSize` and a numeric `lineHeight` by the OS
 * accessibility font scale on its own (`allowFontScaling` defaults true). This
 * guards that the shared `type` scale hands RN the literal values and never
 * multiplies lineHeight by the font scale a second time: that doubled leading
 * spread lines far apart at large text sizes (ticket text-leading-scales-twice).
 */
import { PixelRatio } from 'react-native';
import { type, scaledLineHeight } from '../typography';

const STEPS = ['xs', 'sm', 'base', 'md', 'lg', 'xl', 'display', 'hero'] as const;

// The literal point values of `typeBase`. RN scales them natively, so they are
// the right answer at every OS font scale.
const BASELINE_AT_SCALE_1: Record<(typeof STEPS)[number], { fontSize: number; lineHeight: number }> = {
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 14, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 22 },
  md: { fontSize: 20, lineHeight: 28 },
  lg: { fontSize: 24, lineHeight: 30 },
  xl: { fontSize: 28, lineHeight: 34 },
  display: { fontSize: 32, lineHeight: 38 },
  hero: { fontSize: 44, lineHeight: 52 },
};

describe('type scale — Dynamic Type lineHeight', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders the original literal fontSize/lineHeight at font scale 1.0', () => {
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1);
    for (const step of STEPS) {
      expect(type[step].fontSize).toBe(BASELINE_AT_SCALE_1[step].fontSize);
      expect(type[step].lineHeight).toBe(BASELINE_AT_SCALE_1[step].lineHeight);
    }
  });

  it('does not scale lineHeight itself at any OS font scale, because RN already does', () => {
    // Multiplying here doubled the leading: 22pt rendered at 40pt where 30 is
    // right at the largest iPhone size (ticket text-leading-scales-twice).
    for (const scale of [1, 1.5, 3.5]) {
      jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(scale);
      for (const step of STEPS) {
        expect(type[step].lineHeight).toBe(BASELINE_AT_SCALE_1[step].lineHeight);
      }
      jest.restoreAllMocks();
    }
  });

  it('never lets leading fall below the glyph size it has to hold', () => {
    // RN scales fontSize and lineHeight by the same factor, so a step whose
    // literal lineHeight clears its literal fontSize clears it at every size.
    for (const step of STEPS) {
      expect(type[step].lineHeight).toBeGreaterThanOrEqual(type[step].fontSize);
    }
  });
});

describe('scaledLineHeight — kept only so existing call sites compile', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns its input at every OS font scale', () => {
    for (const scale of [1, 1.5, 3.5]) {
      jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(scale);
      expect(scaledLineHeight(20)).toBe(20);
      jest.restoreAllMocks();
    }
  });
});
