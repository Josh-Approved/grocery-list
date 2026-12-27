/**
 * "Who has this kit?" — one choice out of just you and each shared list.
 *
 * Giving a kit of your own to a list happens at once. Taking it off a list, or
 * moving it to another, asks first, because other people lose it.
 */

import React, { useCallback, useState } from 'react';
import {
  AccessibilityInfo,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Check } from 'lucide-react-native';
import { useConfirm, useReducedMotion, useSheetBottom } from './Dialogs';
import { useOlderPhone } from './useOlderPhone';
import { useKitsStore } from '../store/kits';
import { useListsStore } from '../store/lists';
import { JUST_YOU, followKit, placeOf, sharedListsOf, sharedSecret } from '../store/kitPlaces';
import { kitKey } from '../data/kit';
import { t } from '../i18n';
import { useTheme, fontFamily, space, radius, target, type as ty, hairline, type Colors } from '../theme';

export function useKitPlaceSheet(onMoved?: (key: string) => void): {
  open: (key: string) => void;
  element: React.ReactElement;
} {
  const { c } = useTheme();
  const s = makeStyles(c);
  const reduced = useReducedMotion();
  const sheetBottom = useSheetBottom();
  const confirm = useConfirm();

  const [asked, setAsked] = useState<string | null>(null);
  const kits = useKitsStore((st) => st.kits);
  const moveKit = useKitsStore((st) => st.moveKit);
  const lists = useListsStore((st) => st.lists);

  const key = asked === null ? null : followKit(kits, asked);
  const kit = key === null ? undefined : kits.find((k) => kitKey(k) === key && k.deletedAt == null);
  const shared = sharedListsOf(lists);
  const current = kit ? placeOf(kit, lists) : JUST_YOU;
  const currentList = shared.find((l) => l.id === current);
  const olderPhone = useOlderPhone(currentList && sharedSecret(currentList));

  const open = useCallback((next: string) => setAsked(next), []);
  const close = () => setAsked(null);

  const choose = (to: string) => {
    if (!kit || key === null || to === current) return;
    const move = () => {
      const moved = moveKit(key, to);
      // Null: that list has just left this phone, and its choice with it.
      if (moved === null) return;
      setAsked(moved);
      onMoved?.(moved);
      AccessibilityInfo.announceForAccessibility(
        shared.find((l) => l.id === to)?.name ?? t('kits.justYou')
      );
    };
    if (!currentList) return move();
    const toList = shared.find((l) => l.id === to);
    confirm.open(
      toList
        ? {
            title: t('kits.where.moveTitle', { to: toList.name }),
            message: t('kits.where.moveBody', { to: toList.name, list: currentList.name, name: kit.name }),
            confirmLabel: t('kits.where.move'),
            onConfirm: move,
          }
        : {
            title: t('kits.where.takeOffTitle', { list: currentList.name }),
            message: t('kits.where.takeOffBody', { list: currentList.name, name: kit.name }),
            confirmLabel: t('kits.where.takeOff'),
            destructive: true,
            onConfirm: move,
          }
    );
  };

  const choices = [
    { place: JUST_YOU, name: t('kits.justYou'), hint: t('kits.where.justYouHint') },
    ...shared.map((l) => ({ place: l.id, name: l.name, hint: t('kits.where.listHint') })),
  ];

  const element = (
    <Modal
      visible={!!kit}
      transparent
      animationType={reduced ? 'none' : 'slide'}
      statusBarTranslucent
      onRequestClose={close}
    >
      <View style={s.wrap}>
        <Pressable
          style={s.scrim}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        />
        <View style={[s.sheet, { paddingBottom: sheetBottom }]}>
          <View style={s.headerRow}>
            <Text style={s.title} accessibilityRole="header">
              {t('kits.where.title')}
            </Text>
            <Pressable
              onPress={close}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t('common.done')}
              style={({ pressed }) => [s.doneBtn, pressed && s.pressed]}
            >
              <Text style={s.doneText}>{t('common.done')}</Text>
            </Pressable>
          </View>
          <ScrollView showsVerticalScrollIndicator={false}>
            <Text style={s.body}>{t('kits.where.body')}</Text>
            <View accessibilityRole="radiogroup">
              {choices.map((choice) => {
                const on = choice.place === current;
                return (
                  <Pressable
                    key={choice.place}
                    onPress={() => choose(choice.place)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={choice.name}
                    accessibilityHint={choice.hint}
                    style={({ pressed }) => [s.choice, pressed && s.pressed]}
                  >
                    <View style={s.choiceMain}>
                      <Text style={[s.choiceName, on && s.choiceNameOn]}>{choice.name}</Text>
                      <Text style={s.choiceHint}>{choice.hint}</Text>
                    </View>
                    <View style={s.tick}>
                      {on ? <Check size={20} color={c.accent} strokeWidth={2} /> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {currentList && olderPhone ? (
              <Text style={s.warning}>{t('kits.where.oldPhones', { list: currentList.name })}</Text>
            ) : null}
          </ScrollView>
        </View>
      </View>
      {/* Inside the sheet, or iOS can't show one modal over the other. */}
      {confirm.element}
    </Modal>
  );

  return { open, element };
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    wrap: { flex: 1, justifyContent: 'flex-end' },
    pressed: { opacity: 0.6 },
    scrim: { ...StyleSheet.absoluteFill, backgroundColor: c.bgScrim },
    sheet: {
      backgroundColor: c.bgElevated,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: hairline,
      borderColor: c.hairline,
      paddingHorizontal: space.s6,
      paddingTop: space.s4,
      maxHeight: '88%',
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: space.s3,
    },
    title: { ...ty.md, fontFamily: fontFamily.sansSemibold, color: c.fg, flex: 1, marginRight: space.s3 },
    doneBtn: { flexShrink: 0, minHeight: target.min, justifyContent: 'center', paddingLeft: space.s4 },
    doneText: { ...ty.base, fontFamily: fontFamily.sansSemibold, color: c.fg },
    body: { ...ty.base, fontFamily: fontFamily.sans, color: c.fgMuted, marginBottom: space.s3 },
    choice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s3,
      minHeight: target.min,
      paddingVertical: space.s4,
      borderBottomWidth: hairline,
      borderBottomColor: c.hairline,
    },
    choiceMain: { flex: 1 },
    choiceName: { ...ty.base, fontFamily: fontFamily.sans, color: c.fg },
    choiceNameOn: { fontFamily: fontFamily.sansSemibold },
    choiceHint: { ...ty.sm, fontFamily: fontFamily.sans, color: c.fgMuted, marginTop: space.s1 },
    tick: { width: 20 },
    warning: { ...ty.sm, fontFamily: fontFamily.sans, color: c.fg, marginTop: space.s4 },
  });
}
