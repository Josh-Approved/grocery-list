/**
 * One ingredient on a kit: name and note, the number, and the pencil. The name
 * and the pencil open the same edit sheet; a swipe deletes.
 */

import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Pencil } from 'lucide-react-native';
import { SwipeRow } from './SwipeRow';
import { Stepper } from './Stepper';
import { MAX_QTY } from '../data/list';
import type { KitItem } from '../data/kit';
import { t } from '../i18n';
import { useTheme, fontFamily, space, target, type as ty, type Colors } from '../theme';

/** "Flour, quantity 2, note 500 g". */
function spokenItem(item: KitItem): string {
  const name =
    item.quantity > 1
      ? t('detail.itemWithQtyA11y', { name: item.name, count: item.quantity })
      : item.name;
  return item.note ? t('detail.itemNoteA11y', { item: name, note: item.note }) : name;
}

type Props = {
  item: KitItem;
  onEdit: () => void;
  onDelete: () => void;
  onQuantity: (next: number) => void;
};

export function KitItemRow({ item, onEdit, onDelete, onQuantity }: Props) {
  const { c } = useTheme();
  const s = makeStyles(c);
  return (
    <SwipeRow
      onDelete={onDelete}
      actionLabel={t('common.delete')}
      accessibilityLabel={t('detail.swipeToDeleteA11y', { name: item.name })}
    >
      <View style={s.row}>
        <Pressable
          style={s.tap}
          onPress={onEdit}
          accessibilityRole="button"
          accessibilityLabel={spokenItem(item)}
          accessibilityHint={t('common.edit')}
        >
          <Text style={s.name}>{item.name}</Text>
          {item.note ? <Text style={s.note}>{item.note}</Text> : null}
        </Pressable>

        <Stepper
          value={item.quantity}
          onChange={onQuantity}
          min={1}
          max={MAX_QTY}
          label={t('detail.quantityOf', { name: item.name })}
        />

        <Pressable
          onPress={onEdit}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('detail.editItemA11y', { name: item.name })}
          style={({ pressed }) => [s.iconBtn, pressed && s.pressed]}
        >
          <Pencil size={18} color={c.fgMuted} strokeWidth={1.5} />
        </Pressable>
      </View>
    </SwipeRow>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    pressed: { opacity: 0.6 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: space.s3,
      gap: space.s3,
    },
    tap: {
      flex: 1,
      justifyContent: 'center',
      minHeight: target.min,
      paddingVertical: space.s1,
    },
    name: { ...ty.base, fontFamily: fontFamily.sans, color: c.fg },
    note: { ...ty.sm, fontFamily: fontFamily.sans, color: c.fgMuted, marginTop: space.s1 },
    iconBtn: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
