/**
 * Kits home — every kit the user has: just this person's first, then each
 * shared list's, newest first in each. Opened from a list's sharing screen it
 * shows only that list's.
 *
 * A kit is a reusable bundle of items you buy together for one thing you make.
 * Create one, open it to edit, or rename / duplicate / delete via a per-row
 * overflow menu (cross-platform `Dialogs`, never ActionSheetIOS). You select a
 * kit while adding to a list (the Add-items sheet's Kits tab) — you don't add
 * kits here, you build and keep them.
 *
 * Sibling of ListsHomeScreen; same row + header + empty-state shapes.
 */

import React, { useCallback, useState } from 'react';
import { View, Text, Pressable, FlatList, StyleSheet, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Plus, MoreHorizontal, ChevronRight, Settings } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../App';
import type { KitsTabProps } from './navTypes';
import { useKitsStore } from '../store/kits';
import { useListsStore } from '../store/lists';
import { kitsByPlace, placeOf, sharedListsOf } from '../store/kitPlaces';
import { kitItemCount, kitKey, type Kit } from '../data/kit';
import { useKitPlaceSheet } from '../components/KitPlaceSheet';
import { ScreenHeader } from '../components/ScreenHeader';
import { Snackbar } from '../components/Snackbar';
import { useRemovedKitStore } from '../navigation/removedKit';
import { useActionMenu, usePrompt, useConfirm } from '../components/Dialogs';
import { t } from '../i18n';
import {
  useTheme,
  fontFamily,
  space,
  radius,
  target,
  type as ty,
  hairline,
  type Colors,
} from '../theme';
import { boundedContent } from '../theme';

type Props = KitsTabProps | NativeStackScreenProps<RootStackParamList, 'ListKits'>;

export default function KitsHomeScreen({ navigation, route }: Props) {
  const listId = (route.params as { listId?: string } | undefined)?.listId;
  // Both routes reach the same places from here.
  const go = navigation as KitsTabProps['navigation'];
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const s = makeStyles(c);
  const kits = useKitsStore((st) => st.kits);
  const createKit = useKitsStore((st) => st.createKit);
  const renameKit = useKitsStore((st) => st.renameKit);
  const duplicateKit = useKitsStore((st) => st.duplicateKit);
  const deleteKit = useKitsStore((st) => st.deleteKit);
  const restoreKit = useKitsStore((st) => st.restoreKit);
  const lists = useListsStore((st) => st.lists);
  const shared = sharedListsOf(lists);

  const menu = useActionMenu();
  const prompt = usePrompt();
  const confirm = useConfirm();
  const places = useKitPlaceSheet();
  const removed = useRemovedKitStore((st) => st.removed);
  const dismissRemoved = useCallback(() => useRemovedKitStore.setState({ removed: null }), []);

  // By where they live, newest activity first within each.
  const data = React.useMemo(
    () =>
      kitsByPlace(kits, lists)
        .filter((group) => !listId || group.place === listId)
        .flatMap((group) => [...group.kits].sort((a, b) => b.updatedAt - a.updatedAt)),
    [kits, lists, listId]
  );

  const newKit = useCallback(() => {
    prompt.open({
      title: t('kits.newKit'),
      placeholder: t('kits.newKitPlaceholder'),
      confirmLabel: t('common.create'),
      onSubmit: (name) => {
        const id = createKit(name);
        go.navigate('KitDetail', { kitId: id });
      },
    });
  }, [prompt, createKit, go]);

  const openMenu = useCallback(
    (kit: Kit) => {
      menu.open({
        title: kit.name,
        options: [
          {
            label: t('common.rename'),
            onPress: () =>
              prompt.open({
                title: t('kits.renameKit'),
                initialValue: kit.name,
                selectAll: true,
                confirmLabel: t('common.save'),
                onSubmit: (name) => renameKit(kitKey(kit), name),
              }),
          },
          ...(shared.length > 0
            ? [{ label: t('kits.share'), onPress: () => places.open(kitKey(kit)) }]
            : []),
          {
            label: t('kits.duplicate'),
            onPress: () => duplicateKit(kitKey(kit)),
          },
          {
            label: t('common.delete'),
            destructive: true,
            onPress: () => {
              const list = shared.find((l) => l.id === placeOf(kit, lists));
              confirm.open({
                title: t('kits.deleteKit'),
                message: list
                  ? t('kits.deleteSharedConfirm', { name: kit.name, list: list.name })
                  : t('kits.deleteKitConfirm', { name: kit.name }),
                confirmLabel: t('common.delete'),
                destructive: true,
                onConfirm: () => deleteKit(kitKey(kit)),
              });
            },
          },
        ],
      });
    },
    [menu, prompt, confirm, renameKit, duplicateKit, deleteKit, shared, lists, places.open]
  );

  const renderItem = useCallback(
    ({ item }: { item: Kit }) => {
      const count = kitItemCount(item);
      const items =
        count === 0
          ? t('common.empty')
          : t(count === 1 ? 'kits.itemsOne' : 'kits.itemsOther', { count });
      // With no shared list the answer is always "just you", so it isn't said.
      const list = shared.find((l) => l.id === placeOf(item, lists));
      const where = list ? list.name : t('kits.justYou');
      return (
        <Pressable
          style={({ pressed }) => [s.row, pressed && s.rowPressed]}
          onPress={() => go.navigate('KitDetail', { kitId: kitKey(item) })}
          accessibilityRole="button"
          accessibilityLabel={
            shared.length > 0
              ? t('kits.summaryWhere', { name: item.name, items, where })
              : t('kits.kitSummary', { name: item.name, count })
          }
        >
          <View style={s.rowMain}>
            <Text style={s.rowName} numberOfLines={2}>
              {item.name}
            </Text>
            <Text style={s.rowMeta}>
              {shared.length === 0
                ? items
                : list
                  ? t('kits.metaList', { items, list: list.name })
                  : t('kits.metaJustYou', { items })}
            </Text>
          </View>
          <Pressable
            onPress={() => openMenu(item)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('common.optionsFor', { name: item.name })}
            style={({ pressed }) => [s.iconBtn, pressed && s.rowPressed]}
          >
            <MoreHorizontal size={20} color={c.fgMuted} strokeWidth={1.5} />
          </Pressable>
          <ChevronRight size={20} color={c.fgMuted} strokeWidth={1.5} />
        </Pressable>
      );
    },
    [s, c, go, openMenu, shared, lists]
  );

  // At the accessibility text sizes the title and the button don't fit side by
  // side, and a header that stays put would fill the screen. There the title
  // takes its own line and the header scrolls away with the list.
  const bigText = fontScale >= BIG_TEXT;
  const header = (
    <View style={[s.header, bigText && s.headerBig, bigText && data.length > 0 && s.headerInList]}>
      <View style={[s.headerText, bigText && s.headerTextBig]}>
        <Text style={s.title}>{t('kits.title')}</Text>
        <Text style={s.subtitle}>{t('kits.subtitle')}</Text>
      </View>
      <Pressable
        onPress={newKit}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('kits.newKit')}
        style={({ pressed }) => [s.newBtn, pressed && s.rowPressed]}
      >
        <Plus size={18} color={c.fg} strokeWidth={1.5} />
        <Text style={s.newBtnText}>{t('kits.newKit')}</Text>
      </Pressable>
      <Pressable
        onPress={() => go.navigate('Settings')}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('settings.title')}
        style={({ pressed }) => [s.iconBtn, pressed && s.rowPressed]}
      >
        <Settings size={20} color={c.fgMuted} strokeWidth={1.5} />
      </Pressable>
    </View>
  );

  return (
    <SafeAreaView
      style={s.safe}
      edges={listId ? ['top', 'left', 'right', 'bottom'] : ['top', 'left', 'right']}
    >
      {listId ? (
        <ScreenHeader title={t('share.kitsRow')} onBack={() => navigation.goBack()} />
      ) : (
        !bigText && header
      )}

      <FlatList
        testID="home-list"
        style={s.flex}
        data={data}
        keyExtractor={kitKey}
        renderItem={renderItem}
        contentContainerStyle={data.length === 0 ? s.emptyWrap : s.listContent}
        ListHeaderComponent={bigText && !listId ? header : undefined}
        ItemSeparatorComponent={() => <View style={s.sep} />}
        ListEmptyComponent={
          listId ? (
            <View style={s.empty}>
              <Text style={s.emptyBody}>{t('kits.listEmpty')}</Text>
            </View>
          ) : (
            <View style={s.empty}>
              <Text style={s.emptyTitle}>{t('kits.emptyTitle')}</Text>
              <Text style={s.emptyBody}>{t('kits.emptyBody')}</Text>
              <Pressable
                onPress={newKit}
                accessibilityRole="button"
                accessibilityLabel={t('kits.createKit')}
                style={({ pressed }) => [s.emptyBtn, pressed && s.rowPressed]}
              >
                <Text style={s.emptyBtnText}>{t('kits.createKit')}</Text>
              </Pressable>
            </View>
          )
        }
      />

      <Snackbar
        visible={!!removed}
        message={removed ? t('detail.removed', { name: removed.name }) : ''}
        actionLabel={t('common.undo')}
        onAction={() => removed && restoreKit(removed.key)}
        onDismiss={dismissRemoved}
      />

      {menu.element}
      {prompt.element}
      {confirm.element}
      {places.element}
    </SafeAreaView>
  );
}

/** Above the largest ordinary iPhone text size (1.35), below the first
 *  accessibility one (1.8). Android goes up to 2. */
const BIG_TEXT = 1.5;

function makeStyles(c: Colors) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.bg },
    flex: { flex: 1 },
    rowPressed: { opacity: 0.6 },

    header: {
      ...boundedContent,
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      paddingHorizontal: space.s6,
      paddingTop: space.s5,
      paddingBottom: space.s5,
    },
    headerText: { flex: 1, paddingRight: space.s5 },
    headerBig: { flexWrap: 'wrap' },
    // A list with rows in it already pads its sides.
    headerInList: { paddingHorizontal: 0 },
    headerTextBig: { flex: 0, width: '100%', paddingRight: 0 },
    title: {
      ...ty.xl,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
    },
    subtitle: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      marginTop: space.s2,
    },
    newBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: target.min,
      paddingHorizontal: space.s4,
      gap: space.s2,
      flexShrink: 1,
    },
    newBtnText: {
      ...ty.base,
      flexShrink: 1,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
    },

    listContent: {
      ...boundedContent,
      flexGrow: 1,
      paddingHorizontal: space.s6,
      paddingBottom: space.s8,
    },
    sep: { height: space.s4 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.bgElevated,
      borderWidth: hairline,
      borderColor: c.hairline,
      borderRadius: radius.lg,
      paddingVertical: space.s5,
      paddingLeft: space.s5,
      paddingRight: space.s4,
      gap: space.s3,
    },
    rowMain: { flex: 1 },
    rowName: {
      ...ty.md,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      flexShrink: 1,
    },
    rowMeta: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      marginTop: space.s1,
    },
    iconBtn: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },

    emptyWrap: { ...boundedContent, flexGrow: 1, justifyContent: 'center' },
    empty: { paddingHorizontal: space.s7, alignItems: 'center' },
    emptyTitle: {
      ...ty.md,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      marginBottom: space.s3,
    },
    emptyBody: {
      ...ty.base,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      textAlign: 'center',
      marginBottom: space.s6,
    },
    emptyBtn: {
      minHeight: target.min,
      justifyContent: 'center',
      paddingHorizontal: space.s7,
      backgroundColor: c.inkButton,
      borderRadius: radius.md,
    },
    emptyBtnText: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.inkButtonText,
    },
  });
}
