/**
 * A row that names a thing, says what it is now and opens something: the
 * AboutRow shape, with both the value and the chevron.
 */

import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { useTheme, fontFamily, space, target, type as ty, hairline, type Colors } from '../theme';

export function ValueRow({ label, value, onPress }: { label: string; value: string; onPress: () => void }) {
  const { c } = useTheme();
  const s = makeStyles(c);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      style={({ pressed }) => [s.row, pressed && s.pressed]}
    >
      <Text style={s.label}>{label}</Text>
      <Text style={s.value}>{value}</Text>
      <ChevronRight size={18} color={c.fgMuted} strokeWidth={1.5} />
    </Pressable>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    row: {
      alignSelf: 'stretch',
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s4,
      minHeight: target.min + 6,
      paddingVertical: space.s2,
      borderBottomWidth: hairline,
      borderBottomColor: c.hairline,
    },
    label: { ...ty.base, flex: 1, fontFamily: fontFamily.sans, color: c.fg },
    value: { ...ty.sm, flexShrink: 1, fontFamily: fontFamily.sans, color: c.fgMuted },
    pressed: { opacity: 0.6 },
  });
}
