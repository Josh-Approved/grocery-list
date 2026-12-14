/**
 * A back-button + title row for a non-root screen (Settings, a detail screen).
 * Bounded to the content column, 44pt targets, sentence-case title. Optional
 * trailing action slot. Canonical, app-agnostic — synced by `sync.mjs
 * app-shell`; do not fork.
 *
 * The trailing slot sizes to its content (never narrower than 44pt) and the
 * leading slot matches it, so a word-sized action like "Done" fits in every
 * locale while the title stays centred.
 *
 * `HeaderDoneButton` is THE confirm action for an editor or a multi-field
 * spoke: a labelled "Done" pill, inset from the edges. Never a bare
 * checkmark: in an app where a check means "mark complete", a check in the
 * corner reads as "complete this", not "save my edits" (Josh, 2026-11-29).
 */

import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { t } from '../i18n';
import {
  useTheme,
  fontFamily,
  space,
  target,
  type as ty,
  radius,
  boundedContent,
  type Colors,
} from '../theme';

type Props = {
  title: string;
  onBack: () => void;
  /** Optional trailing element (an action button). Reserves a 44pt slot when
   *  absent so the title stays centered. */
  right?: React.ReactNode;
  /** Ref to the title element — a newly-presented surface (e.g. a drill-down
   *  pane) passes this so it can move screen-reader focus to its top. */
  titleRef?: React.Ref<React.ComponentRef<typeof Text>>;
};

export function ScreenHeader({ title, onBack, right, titleRef }: Props) {
  const { c } = useTheme();
  const s = makeStyles(c);
  // Both side slots share the wider one's width so the title stays centred.
  // Only ever grows, so a re-measure can't oscillate.
  const [sideW, setSideW] = useState<number>(target.min);
  return (
    <View style={s.header}>
      <View style={[s.side, { width: sideW }]}>
        <Pressable
          onPress={onBack}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          style={({ pressed }) => [s.iconBtn, pressed && s.pressed]}
        >
          <ChevronLeft size={24} color={c.fg} strokeWidth={1.5} />
        </Pressable>
      </View>
      <Text ref={titleRef} style={s.title} numberOfLines={2} accessibilityRole="header">
        {title}
      </Text>
      <View
        style={[s.side, s.sideEnd, { minWidth: sideW }]}
        onLayout={(e) => {
          const w = Math.ceil(e.nativeEvent.layout.width);
          if (w > sideW) setSideW(w);
        }}
      >
        {right}
      </View>
    </View>
  );
}

type DoneProps = {
  onPress: () => void;
  disabled?: boolean;
};

/** The header confirm for an editor or spoke: a "Done" pill (see file note). */
export function HeaderDoneButton({ onPress, disabled }: DoneProps) {
  const { c } = useTheme();
  const s = makeStyles(c);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={t('common.done')}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [s.doneBtn, pressed && s.pressed, disabled && s.disabled]}
    >
      <Text style={s.doneText}>{t('common.done')}</Text>
    </Pressable>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    header: {
      ...boundedContent,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.s4,
      paddingVertical: space.s3,
    },
    title: {
      ...ty.md,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      // Bounded to the space between the fixed-width icon slots (not
      // intrinsic content width) so a 2-line wrap at large Dynamic Type
      // sizes can't overlap the trailing icon.
      flex: 1,
      textAlign: 'center',
    },
    side: {
      minHeight: target.min,
      justifyContent: 'center',
      alignItems: 'flex-start',
    },
    sideEnd: { alignItems: 'flex-end' },
    iconBtn: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // 36pt tall inside the 44pt row (hitSlop makes up the target), pulled in
    // from the edge so it mirrors the back chevron's inset instead of sitting
    // flush against the corner of a sheet.
    doneBtn: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: space.s4,
      marginRight: space.s3,
      borderRadius: radius.pill,
      backgroundColor: c.inkButton,
    },
    doneText: { ...ty.sm, fontFamily: fontFamily.sansSemibold, color: c.inkButtonText },
    pressed: { opacity: 0.6 },
    disabled: { opacity: 0.4 },
  });
}
