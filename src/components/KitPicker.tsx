/**
 * KitPicker — the "Kits" tab inside the list Add-items sheet.
 *
 * Lists this list's own kits first, then your others; tapping one drops all its
 * ingredients onto the current list in a single tap, with their remembered
 * quantities, notes + aisles. Numbers of items already on the list add up, and
 * the add is undoable. A kit that is still waiting on the list asks first. You
 * don't build kits here — that's the Kits tab — you select them.
 *
 * Cross-platform: pure RN, design-system tokens. Lives inside a parent that
 * provides the SafeAreaProvider.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { AccessibilityInfo, Platform, View, Text, Pressable, FlatList, StyleSheet } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Plus } from 'lucide-react-native';
import { Snackbar } from './Snackbar';
import { useConfirm } from './Dialogs';
import { useListsStore } from '../store/lists';
import { useKitsStore } from '../store/kits';
import { addKitToList, isKitWaiting, useKitAddsStore, type KitAdded } from '../store/kitAdds';
import { kitsForList } from '../store/kitPlaces';
import { kitKey, visibleKitItems, type Kit } from '../data/kit';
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

interface Props {
  listId: string;
}

const PREVIEW_NAMES = 3;

/** The first few names, and how many more. */
function shortList(names: string[]): string {
  const first = names.slice(0, PREVIEW_NAMES).join(', ');
  const extra = names.length - PREVIEW_NAMES;
  return extra > 0 ? t('kits.previewMore', { names: first, count: extra }) : first;
}

function addedMessage({ count, raised }: KitAdded): string {
  if (raised.length === 0) {
    return t(count === 1 ? 'kits.addedOne' : 'kits.addedOther', { count });
  }
  return t(count === 1 ? 'kits.addedOneRaised' : 'kits.addedRaisedOther', {
    count,
    raised: shortList(raised),
  });
}

export default function KitPicker({ listId }: Props) {
  const { c } = useTheme();
  const s = makeStyles(c);

  const lists = useListsStore((st) => st.lists);
  const kits = useKitsStore((st) => st.kits);
  const confirm = useConfirm();

  const [snack, setSnack] = useState<{
    message: string;
    undo?: () => void;
  } | null>(null);

  const data = useMemo(() => {
    const newest = [...kits].sort((a, b) => b.updatedAt - a.updatedAt);
    const { here, others } = kitsForList(newest, lists, listId);
    return [...here, ...others];
  }, [kits, lists, listId]);

  const put = useCallback(
    (kit: Kit) => {
      const done = addKitToList(listId, kitKey(kit));
      if (done.empty) {
        setSnack({ message: t('kits.kitEmpty') });
        return;
      }
      Haptics.selectionAsync().catch(() => {});
      if (done.count === 0) {
        setSnack({ message: t('kits.allPresent') });
        return;
      }
      const message = addedMessage(done);
      // Android reads the message bar by itself; iOS has to be told.
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
      setSnack({ message, undo: done.undo });
    },
    [listId]
  );

  const addKit = useCallback(
    (kit: Kit) => {
      const list = useListsStore.getState().lists.find((l) => l.id === listId);
      if (!list || !isKitWaiting(useKitAddsStore.getState().adds, list, kitKey(kit))) {
        put(kit);
        return;
      }
      confirm.open({
        title: t('kits.againTitle', { name: kit.name }),
        message: t('kits.againBody'),
        confirmLabel: t('kits.again'),
        onConfirm: () => put(kit),
      });
    },
    [listId, put, confirm]
  );

  const renderItem = useCallback(
    ({ item: kit }: { item: Kit }) => {
      const items = visibleKitItems(kit);
      const count = items.length;
      const preview = items.slice(0, PREVIEW_NAMES).map((it) => it.name).join(', ');
      const extra = count - PREVIEW_NAMES;
      const previewText =
        count === 0
          ? t('common.empty')
          : extra > 0
            ? t('kits.previewMore', { names: preview, count: extra })
            : preview;
      return (
        <Pressable
          style={({ pressed }) => [s.row, pressed && s.pressed]}
          onPress={() => addKit(kit)}
          accessibilityRole="button"
          // Leads with the kit's own name — the words on the row — so Voice
          // Control can match them; the action moves to the hint.
          accessibilityLabel={t('kits.addKitA11y', { name: kit.name, count })}
          accessibilityHint={t('kits.addKitHint')}
        >
          <View style={s.rowMain}>
            <Text style={s.rowName} numberOfLines={2}>
              {kit.name}
            </Text>
            <Text style={s.rowPreview} numberOfLines={2}>
              {previewText}
            </Text>
          </View>
          <View
            style={s.addBadge}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Plus size={18} color={c.accent} strokeWidth={2} />
          </View>
        </Pressable>
      );
    },
    [s, c, addKit]
  );

  return (
    <View style={s.flex}>
      <FlatList
        data={data}
        keyExtractor={kitKey}
        renderItem={renderItem}
        ItemSeparatorComponent={() => <View style={s.sep} />}
        contentContainerStyle={data.length === 0 ? s.emptyWrap : s.listContent}
        ListHeaderComponent={
          data.length > 0 ? <Text style={s.hint}>{t('kits.pickHint')}</Text> : undefined
        }
        ListEmptyComponent={
          <View style={s.empty}>
            <Text style={s.emptyTitle}>{t('kits.emptyTitle')}</Text>
            <Text style={s.emptyBody}>{t('kits.emptyInSheet')}</Text>
          </View>
        }
      />

      <Snackbar
        visible={!!snack}
        message={snack?.message ?? ''}
        actionLabel={snack?.undo ? t('common.undo') : undefined}
        onAction={snack?.undo}
        onDismiss={() => setSnack(null)}
      />
      {confirm.element}
    </View>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    flex: { flex: 1 },
    pressed: { opacity: 0.6 },

    hint: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      marginBottom: space.s4,
    },
    listContent: {
      paddingHorizontal: space.s6,
      paddingTop: space.s4,
      paddingBottom: space.s9,
    },
    sep: { height: space.s3 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.bgElevated,
      borderWidth: hairline,
      borderColor: c.hairline,
      borderRadius: radius.lg,
      paddingVertical: space.s4,
      paddingLeft: space.s5,
      paddingRight: space.s4,
      gap: space.s3,
    },
    rowMain: { flex: 1 },
    rowName: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      flexShrink: 1,
    },
    rowPreview: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      marginTop: space.s1,
    },
    addBadge: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: c.accentBg,
    },

    emptyWrap: { flexGrow: 1, justifyContent: 'center' },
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
    },
  });
}
