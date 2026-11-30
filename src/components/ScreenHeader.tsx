/**
 * A back-button + title row for a non-root screen (Settings, a detail screen).
 * Bounded to the content column, 44pt targets, sentence-case title. Optional
 * trailing action slot. Canonical, app-agnostic — synced by `sync.mjs
 * app-shell`; do not fork.
 */

import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { t } from '../i18n';
import {
  useTheme,
  fontFamily,
  space,
  target,
  type as ty,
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
  return (
    <View style={s.header}>
      <Pressable
        onPress={onBack}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('common.back')}
        style={({ pressed }) => [s.iconBtn, pressed && s.pressed]}
      >
        <ChevronLeft size={24} color={c.fg} strokeWidth={1.5} />
      </Pressable>
      <Text ref={titleRef} style={s.title} numberOfLines={2} accessibilityRole="header">
        {title}
      </Text>
      <View style={s.iconBtn}>{right}</View>
    </View>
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
    iconBtn: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: { opacity: 0.6 },
  });
}
