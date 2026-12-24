/**
 * Lists home — every list the user has, newest first.
 *
 * Create a list, open one, or rename / duplicate / delete via a per-row
 * overflow menu (cross-platform `Dialogs`, never ActionSheetIOS). Sharing is
 * wired at build step 4; Settings at step 6.
 */

import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import Animated from 'react-native-reanimated';
import { GestureDetector } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePullRevealFooter } from '../components/usePullRevealFooter';
import { Plus, MoreHorizontal, ChevronRight, Settings, Link2 } from 'lucide-react-native';
import type { ListsTabProps } from './navTypes';
import { useListsStore } from '../store/lists';
import { listStats, type GroceryList } from '../data/list';
import { useActionMenu, usePrompt, useConfirm } from '../components/Dialogs';
import TipJarSheet from '../components/TipJarSheet';
import { FundingFooter } from '../components/FundingFooter';
import { TIP_PRODUCT_IDS } from '../constants/tipProducts';
import { TIP_JAR_ENABLED } from '../lib/links';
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

type Props = ListsTabProps;

export default function ListsHomeScreen({ navigation }: Props) {
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const s = makeStyles(c);
  const lists = useListsStore((st) => st.lists);
  const createList = useListsStore((st) => st.createList);
  const renameList = useListsStore((st) => st.renameList);
  const duplicateList = useListsStore((st) => st.duplicateList);
  const deleteList = useListsStore((st) => st.deleteList);

  const menu = useActionMenu();
  const prompt = usePrompt();
  const confirm = useConfirm();
  const [tipVisible, setTipVisible] = useState(false);
  const {
    pullToReveal,
    reveal,
    gesture,
    onScroll,
    onScrollViewLayout,
    onContentSizeChange,
  } = usePullRevealFooter();

  const newList = useCallback(() => {
    prompt.open({
      title: t('home.newList'),
      placeholder: t('home.newListPlaceholder'),
      confirmLabel: t('common.create'),
      onSubmit: (name) => {
        const id = createList(name);
        navigation.navigate('ListDetail', { listId: id });
      },
    });
  }, [prompt, createList, navigation]);

  const openMenu = useCallback(
    (list: GroceryList) => {
      menu.open({
        title: list.name,
        options: [
          {
            label: t('common.rename'),
            onPress: () =>
              prompt.open({
                title: t('home.renameList'),
                initialValue: list.name,
                selectAll: true,
                confirmLabel: t('common.save'),
                onSubmit: (name) => renameList(list.id, name),
              }),
          },
          {
            label: list.shareIdentity
              ? t('home.sharingSettings')
              : t('home.share'),
            onPress: () =>
              navigation.navigate('Share', { listId: list.id }),
          },
          {
            label: t('home.duplicate'),
            onPress: () => duplicateList(list.id),
          },
          {
            label: t('common.delete'),
            destructive: true,
            onPress: () =>
              confirm.open({
                title: t('detail.deleteList'),
                message: t('detail.deleteListConfirm'),
                confirmLabel: t('common.delete'),
                destructive: true,
                onConfirm: () => deleteList(list.id),
              }),
          },
        ],
      });
    },
    [menu, prompt, confirm, renameList, duplicateList, deleteList, navigation]
  );

  const renderItem = useCallback(
    ({ item }: { item: GroceryList }) => {
      const { total, checked } = listStats(item);
      const pct = total === 0 ? 0 : checked / total;
      const shared = !!item.shareIdentity;
      return (
        <Pressable
          style={({ pressed }) => [s.row, pressed && s.rowPressed]}
          onPress={() => navigation.navigate('ListDetail', { listId: item.id })}
          accessibilityRole="button"
          accessibilityLabel={t(
            shared ? 'home.listSummaryShared' : 'home.listSummary',
            { name: item.name, checked, total }
          )}
        >
          <View style={s.rowMain}>
            <View style={s.nameRow}>
              <Text style={s.rowName} numberOfLines={2}>
                {item.name}
              </Text>
              {shared && (
                <Link2
                  size={15}
                  color={c.accent}
                  strokeWidth={2}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                />
              )}
            </View>
            <Text style={s.rowMeta}>
              {total === 0
                ? t('common.empty')
                : t('common.countChecked', { checked, total })}
            </Text>
            <View style={s.track}>
              <View style={[s.fill, { width: `${Math.round(pct * 100)}%` }]} />
            </View>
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
    [s, c, navigation, openMenu]
  );

  // At the accessibility text sizes the title and the button don't fit side by
  // side, and a header that stays put would fill the screen. There the title
  // takes its own line and the header scrolls away with the list.
  const bigText = fontScale >= BIG_TEXT;
  const header = (
    <View style={[s.header, bigText && s.headerBig, bigText && lists.length > 0 && s.headerInList]}>
      <View style={[s.headerText, bigText && s.headerTextBig]}>
        <Text style={s.title}>{t('home.title')}</Text>
        <Text style={s.subtitle}>{t('home.subtitle')}</Text>
      </View>
      <Pressable
        onPress={newList}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('home.newList')}
        style={({ pressed }) => [s.newBtn, pressed && s.rowPressed]}
      >
        <Plus size={18} color={c.fg} strokeWidth={1.5} />
        <Text style={s.newBtnText}>{t('home.newList')}</Text>
      </Pressable>
      <Pressable
        onPress={() => navigation.navigate('Settings')}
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
    <SafeAreaView style={s.safe} edges={['top', 'left', 'right']}>
      {!bigText && header}

      {/* GestureDetector carries the Android over-pull (inert on iOS); the pan
          recognises simultaneously with the list's own scroll. */}
      <GestureDetector gesture={gesture}>
        <Animated.FlatList
          testID="home-list"
          style={s.flex}
          data={lists}
          keyExtractor={(l: GroceryList) => l.id}
          renderItem={renderItem}
          onScroll={pullToReveal ? onScroll : undefined}
          scrollEventThrottle={16}
          alwaysBounceVertical={pullToReveal}
          overScrollMode={pullToReveal ? 'never' : 'auto'}
          onLayout={onScrollViewLayout}
          onContentSizeChange={onContentSizeChange}
          contentContainerStyle={
            lists.length === 0 ? s.emptyWrap : s.listContent
          }
          ListHeaderComponent={bigText ? header : undefined}
          ItemSeparatorComponent={() => <View style={s.sep} />}
          ListFooterComponentStyle={lists.length === 0 ? undefined : s.footerCell}
          ListEmptyComponent={
            <View style={s.empty}>
              <Text style={s.emptyTitle}>{t('home.emptyTitle')}</Text>
              <Text style={s.emptyBody}>{t('home.emptyBody')}</Text>
              <Pressable
                onPress={newList}
                accessibilityRole="button"
                accessibilityLabel={t('home.createList')}
                style={({ pressed }) => [s.emptyBtn, pressed && s.rowPressed]}
              >
                <Text style={s.emptyBtnText}>{t('home.createList')}</Text>
              </Pressable>
            </View>
          }
          ListFooterComponent={
            <View style={s.footerHolder}>
              <FundingFooter
                onSupport={
                  TIP_JAR_ENABLED ? () => setTipVisible(true) : undefined
                }
                reveal={reveal}
                pullToReveal={pullToReveal}
              />
            </View>
          }
        />
      </GestureDetector>

      {tipVisible && (
        <TipJarSheet
          visible
          onDismiss={() => setTipVisible(false)}
          productIds={TIP_PRODUCT_IDS}
        />
      )}

      {menu.element}
      {prompt.element}
      {confirm.element}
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

    // flexGrow lets a short list fill the screen so the footer (the list's
    // ListFooterComponent) rests at the BOTTOM of the scroll.
    listContent: { ...boundedContent, flexGrow: 1, paddingHorizontal: space.s6, paddingBottom: space.s8 },
    // Pushed to the bottom of the scroll when the list is short; flows after the
    // last row when the list is long. Over-pull reveals the wordmark.
    footerHolder: { marginTop: 'auto' },
    // FlatList wraps the footer in its own cell, so marginTop:'auto' alone can't
    // reach the bottom; this cell grows instead. With no lists, `empty` grows.
    footerCell: { flexGrow: 1, justifyContent: 'flex-end' },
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
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s2,
    },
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
      marginBottom: space.s3,
    },
    track: {
      height: 4,
      borderRadius: radius.pill,
      backgroundColor: c.bgSubtle,
      overflow: 'hidden',
    },
    fill: {
      height: 4,
      borderRadius: radius.pill,
      backgroundColor: c.appAccent,
    },
    iconBtn: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },

    emptyWrap: { ...boundedContent, flexGrow: 1, justifyContent: 'center' },
    // Grows (content centred) so the footer below it lands at the bottom.
    empty: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.s7, alignItems: 'center' },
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
