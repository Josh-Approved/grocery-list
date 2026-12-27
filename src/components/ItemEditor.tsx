/**
 * Item editor — the bottom sheet behind each row's pencil.
 *
 * The list row itself is now a single tap target that checks/unchecks (the
 * dominant gesture while shopping). Everything else about an item — its name,
 * its note (shown in FULL here, multi-line, where the row only previews it),
 * its quantity, its aisle, whether it's a usual, and deleting it — lives in
 * this one sheet, reached by the row's trailing pencil. That split is what
 * makes "where do I tap to edit vs. check off" unambiguous and kills the old
 * bug where tapping a truncated note crossed the item off.
 *
 * App-specific (not a synced canonical component), so it reads the stores
 * directly. Delete bubbles up via `onRemove` so the screen owns the Undo
 * snackbar (the "hard to lose" tenet). Name/note commit on close; quantity,
 * aisle, and usual apply immediately, matching the app's instant-with-undo feel.
 *
 * A kit's item opens the same sheet, with its name, note, number and Delete: a
 * kit has no aisles or usuals to pick.
 *
 * Cross-platform: pure RN `Modal` + the shared dialog tokens — no
 * `ActionSheetIOS` / `Alert.prompt` (canon § Cross-platform functional parity).
 */

import React, { useCallback, useState } from 'react';
import {
  Modal,
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
} from 'react-native';
import { Plus, Star, Trash2 } from 'lucide-react-native';
import { useReducedMotion, useSheetBottom } from './Dialogs';
import { Stepper } from './Stepper';
import { useListsStore } from '../store/lists';
import { useAccountStore } from '../store/account';
import { useKitsStore } from '../store/kits';
import { kitKey, type KitItem } from '../data/kit';
import { MAX_QTY, type GroceryItem } from '../data/list';
import { MAX_NOTE } from '../data/note';
import { DEFAULT_CATEGORY_ORDER, categoryLabel } from '../data/categories';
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

/** Delete bubbles to the screen so it can offer Undo (the screen owns the
 *  snackbar). */
type EditTarget =
  | { listId: string; itemId: string; onRemove: (item: GroceryItem) => void; kitKey?: undefined }
  | { kitKey: string; itemId: string; onRemove: (item: KitItem) => void; listId?: undefined };

/** The name and note the item has now, or undefined once it is gone. */
function liveItem(cfg: EditTarget): GroceryItem | KitItem | undefined {
  if (cfg.listId !== undefined) {
    const list = useListsStore.getState().lists.find((l) => l.id === cfg.listId);
    return list?.items.find((i) => i.id === cfg.itemId);
  }
  const kit = useKitsStore.getState().getKit(cfg.kitKey);
  return kit?.items.find((i) => i.id === cfg.itemId && i.deletedAt == null);
}

export function useItemEditor(): {
  open: (cfg: EditTarget) => void;
  element: React.ReactElement;
} {
  const { c } = useTheme();
  const s = makeStyles(c);
  const reduced = useReducedMotion();
  const sheetBottom = useSheetBottom();

  const [target_, setTarget] = useState<EditTarget | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  // What the fields showed when the sheet opened. A field left alone is not
  // written back, or it would undo a change that arrived while the sheet was up.
  const [opened, setOpened] = useState({ name: '', note: '' });
  // Inline "create a new aisle" affordance within the aisle picker.
  const [addingAisle, setAddingAisle] = useState(false);
  const [aisleDraft, setAisleDraft] = useState('');

  // Live list or kit and item, so quantity/aisle/usual edits reflect instantly
  // in the sheet, and a freshly created aisle appears among the chips at once.
  const list = useListsStore((st) =>
    target_?.listId !== undefined ? st.lists.find((l) => l.id === target_.listId) : undefined
  );
  const kit = useKitsStore((st) =>
    target_?.kitKey !== undefined ? st.kits.find((k) => kitKey(k) === target_.kitKey) : undefined
  );
  const forKit = target_?.kitKey !== undefined;
  const listItem = list?.items.find((i) => i.id === target_?.itemId);
  const item: GroceryItem | KitItem | undefined = forKit
    ? kit?.items.find((i) => i.id === target_?.itemId && i.deletedAt == null)
    : listItem;
  const categoryOrder = list?.categoryOrder ?? DEFAULT_CATEGORY_ORDER;

  const setQuantity = useListsStore((st) => st.setQuantity);
  const recategorize = useListsStore((st) => st.recategorize);
  const addCategory = useListsStore((st) => st.addCategory);
  const setItemName = useListsStore((st) => st.setName);
  const setItemNote = useListsStore((st) => st.setNote);

  const isStaple = useAccountStore((st) => st.isStaple);
  const addStaple = useAccountStore((st) => st.addStaple);
  const removeStaple = useAccountStore((st) => st.removeStaple);

  const setKitItemName = useKitsStore((st) => st.setKitItemName);
  const setKitItemNote = useKitsStore((st) => st.setKitItemNote);
  const setKitItemQuantity = useKitsStore((st) => st.setKitItemQuantity);

  const open = useCallback((cfg: EditTarget) => {
    const found = liveItem(cfg);
    setName(found?.name ?? '');
    setNote(found?.note ?? '');
    setOpened({ name: found?.name ?? '', note: found?.note ?? '' });
    setAddingAisle(false);
    setAisleDraft('');
    setTarget(cfg);
  }, []);

  const commitAisle = useCallback(() => {
    Keyboard.dismiss();
    const cur = target_;
    const draft = aisleDraft.trim();
    if (cur?.listId !== undefined && draft) {
      const key = addCategory(cur.listId, draft);
      if (key) recategorize(cur.listId, cur.itemId, key);
    }
    setAddingAisle(false);
    setAisleDraft('');
  }, [target_, aisleDraft, addCategory, recategorize]);

  const commitAndClose = useCallback(() => {
    const cur = target_;
    if (cur) {
      const live = liveItem(cur);
      if (live) {
        const nextName = name.trim();
        // Only write when actually changed — an unchanged close shouldn't bump
        // updatedAt and ripple a no-op through sync.
        if (nextName && nextName !== opened.name && nextName !== live.name) {
          if (cur.listId !== undefined) setItemName(cur.listId, cur.itemId, nextName);
          else setKitItemName(cur.kitKey, cur.itemId, nextName);
        }
        if (note !== opened.note && note.trim() !== (live.note ?? '')) {
          if (cur.listId !== undefined) setItemNote(cur.listId, cur.itemId, note);
          else setKitItemNote(cur.kitKey, cur.itemId, note);
        }
      }
    }
    setAddingAisle(false);
    setAisleDraft('');
    setTarget(null);
  }, [target_, name, note, opened, setItemName, setItemNote, setKitItemName, setKitItemNote]);

  const handleDelete = useCallback(() => {
    const cur = target_;
    if (cur && item) {
      setTarget(null);
      // The item is the kind that goes with this target.
      (cur.onRemove as (removed: typeof item) => void)(item);
      return;
    }
    setTarget(null);
  }, [target_, item]);

  const changeQuantity = (q: number) => {
    if (!target_) return;
    if (target_.listId !== undefined) setQuantity(target_.listId, target_.itemId, q);
    else setKitItemQuantity(target_.kitKey, target_.itemId, q);
  };

  const toggleUsual = useCallback(() => {
    if (!item) return;
    if (isStaple(item.name)) removeStaple(item.name);
    else addStaple(item.name);
  }, [item, isStaple, addStaple, removeStaple]);

  const usual = item ? isStaple(item.name) : false;

  const element = (
    <Modal
      visible={!!target_ && !!item}
      transparent
      animationType={reduced ? 'none' : 'slide'}
      statusBarTranslucent
      onRequestClose={commitAndClose}
    >
      <KeyboardAvoidingView
        style={s.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={s.overlay}
          onPress={commitAndClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <Pressable
            style={[s.sheet, { paddingBottom: sheetBottom }]}
            onPress={(e) => e.stopPropagation()}
          >
            {item ? (
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <View style={s.headerRow}>
                  <Text style={s.title} accessibilityRole="header">
                    {t('detail.editItem')}
                  </Text>
                  <Pressable
                    onPress={commitAndClose}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t('common.done')}
                    style={({ pressed }) => [s.doneBtn, pressed && s.pressed]}
                  >
                    <Text style={s.doneText}>{t('common.done')}</Text>
                  </Pressable>
                </View>

                <Text style={s.fieldLabel}>{t('detail.itemNameLabel')}</Text>
                <TextInput
                  style={s.input}
                  value={name}
                  onChangeText={setName}
                  placeholder={t('detail.itemNameLabel')}
                  placeholderTextColor={c.fgMuted}
                  returnKeyType="done"
                  accessibilityLabel={t('detail.itemNameLabel')}
                />

                <Text style={s.fieldLabel}>{t(forKit ? 'kits.noteLabel' : 'detail.noteTitle')}</Text>
                <TextInput
                  style={[s.input, s.noteInput]}
                  value={note}
                  onChangeText={setNote}
                  placeholder={t(forKit ? 'kits.notePlaceholder' : 'detail.notePlaceholder')}
                  placeholderTextColor={c.fgMuted}
                  multiline
                  maxLength={Math.max(MAX_NOTE, opened.note.length)}
                  accessibilityLabel={t(forKit ? 'kits.noteLabel' : 'detail.noteTitle')}
                  accessibilityHint={forKit ? t('kits.noteHint') : undefined}
                />
                {forKit ? <Text style={s.noteHint}>{t('kits.noteHint')}</Text> : null}

                <View style={s.qtyRow}>
                  <Text style={[s.fieldLabel, s.qtyLabel]}>
                    {t('detail.quantityLabel')}
                  </Text>
                  <Stepper
                    value={item.quantity}
                    min={1}
                    max={MAX_QTY}
                    onChange={changeQuantity}
                    label={t('detail.quantityOf', { name: item.name })}
                  />
                </View>

                {!forKit ? (
                  <>
                    <Text style={s.fieldLabel}>{t('detail.aisleLabel')}</Text>
                    <View style={s.chips}>
                      {categoryOrder.map((cat) => {
                        const on = cat === item.category;
                        return (
                          <Pressable
                            key={cat}
                            onPress={() =>
                              target_?.listId !== undefined &&
                              recategorize(target_.listId, target_.itemId, cat)
                            }
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityState={{ selected: on }}
                            accessibilityLabel={categoryLabel(cat)}
                            style={({ pressed }) => [
                              s.chip,
                              on && s.chipOn,
                              pressed && s.pressed,
                            ]}
                          >
                            <Text style={[s.chipText, on && s.chipTextOn]}>
                              {categoryLabel(cat)}
                            </Text>
                          </Pressable>
                        );
                      })}
                      {!addingAisle ? (
                        <Pressable
                          onPress={() => setAddingAisle(true)}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={t('detail.newAisle')}
                          style={({ pressed }) => [
                            s.chip,
                            s.chipAdd,
                            pressed && s.pressed,
                          ]}
                        >
                          <Plus size={14} color={c.fgMuted} strokeWidth={1.5} />
                          <Text style={[s.chipText, s.chipAddText]}>
                            {t('detail.newAisle')}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {addingAisle ? (
                      <View style={s.aisleInputRow}>
                        <TextInput
                          style={[s.input, s.aisleInput]}
                          value={aisleDraft}
                          onChangeText={setAisleDraft}
                          placeholder={t('detail.newAislePlaceholder')}
                          placeholderTextColor={c.fgMuted}
                          autoFocus
                          returnKeyType="done"
                          maxLength={40}
                          onSubmitEditing={commitAisle}
                          accessibilityLabel={t('detail.newAislePlaceholder')}
                        />
                        <Pressable
                          onPress={commitAisle}
                          disabled={aisleDraft.trim().length === 0}
                          accessibilityRole="button"
                          accessibilityLabel={t('common.add')}
                          style={({ pressed }) => [
                            s.aisleAddBtn,
                            aisleDraft.trim().length === 0 && s.aisleAddDisabled,
                            pressed && s.pressed,
                          ]}
                        >
                          <Text style={s.aisleAddText}>{t('common.add')}</Text>
                        </Pressable>
                      </View>
                    ) : null}

                  </>
                ) : null}

                <View style={s.divider} />

                {/*
                 * Usuals (left) and Remove (right) as two distinct, half-width
                 * buttons with a real gap between them. They used to be stacked
                 * full-width rows that were easy to fat-finger; separating them
                 * side by side — and giving Remove its own danger-tinted button —
                 * makes the destructive action both easy to hit and hard to hit
                 * by accident.
                 */}
                <View style={s.actions}>
                  {!forKit ? (
                    <Pressable
                      onPress={toggleUsual}
                      accessibilityRole="button"
                      accessibilityState={{ selected: usual }}
                      // Voice Control matches the label against what a person can
                      // SEE, so the label has to be the visible word. The verb
                      // moves to the hint (de: "Als Stammartikel speichern" put
                      // the visible "Stammartikel" in the middle, so speaking it
                      // matched nothing).
                      accessibilityLabel={t('detail.usual')}
                      accessibilityHint={
                        usual
                          ? t('detail.removeFromUsuals')
                          : t('detail.saveAsUsual')
                      }
                      style={({ pressed }) => [
                        s.actionBtn,
                        usual ? s.usualBtnOn : s.usualBtn,
                        pressed && s.pressed,
                      ]}
                    >
                      <Star
                        size={18}
                        color={usual ? c.accent : c.fgMuted}
                        strokeWidth={1.5}
                        fill={usual ? c.accent : 'transparent'}
                      />
                      <Text
                        style={[s.actionBtnText, usual && s.usualBtnTextOn]}
                        numberOfLines={1}
                      >
                        {t('detail.usual')}
                      </Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    onPress={handleDelete}
                    accessibilityRole="button"
                    accessibilityLabel={t(forKit ? 'common.delete' : 'detail.remove')}
                    style={({ pressed }) => [
                      s.actionBtn,
                      s.removeBtn,
                      pressed && s.pressed,
                    ]}
                  >
                    <Trash2 size={18} color={c.danger} strokeWidth={1.5} />
                    <Text
                      style={[s.actionBtnText, s.removeBtnText]}
                      numberOfLines={1}
                    >
                      {t(forKit ? 'common.delete' : 'detail.remove')}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            ) : null}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );

  return { open, element };
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    flex: { flex: 1 },
    pressed: { opacity: 0.6 },

    overlay: {
      flex: 1,
      backgroundColor: c.bgScrim,
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.bgElevated,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: hairline,
      borderColor: c.hairline,
      paddingHorizontal: space.s7,
      paddingTop: space.s4,
      paddingBottom: space.s7,
      maxHeight: '88%',
    },

    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: space.s3,
    },
    title: {
      ...ty.md,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      flex: 1,
      marginRight: space.s3,
    },
    doneBtn: {
      flexShrink: 0,
      minHeight: target.min,
      justifyContent: 'center',
      paddingLeft: space.s4,
    },
    doneText: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
    },

    fieldLabel: {
      ...ty.xs,
      fontFamily: fontFamily.sansSemibold,
      color: c.fgMuted,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      marginTop: space.s5,
      marginBottom: space.s2,
    },
    input: {
      ...ty.base,
      lineHeight: undefined, // the font's own leading; a set one sinks the text
      fontFamily: fontFamily.sans,
      color: c.fg,
      backgroundColor: c.bg,
      borderWidth: hairline,
      borderColor: c.hairlineStrong,
      borderRadius: radius.md,
      paddingHorizontal: space.s5,
      paddingVertical: space.s4,
      minHeight: target.min,
    },
    noteInput: {
      lineHeight: ty.base.lineHeight,
      minHeight: 84,
      textAlignVertical: 'top',
    },

    noteHint: { ...ty.sm, fontFamily: fontFamily.sans, color: c.fgMuted, marginTop: space.s2 },

    qtyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: space.s5,
    },
    qtyLabel: { marginTop: 0, marginBottom: 0 },

    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: space.s2,
    },
    chip: {
      minHeight: 38,
      paddingHorizontal: space.s4,
      justifyContent: 'center',
      borderRadius: radius.pill,
      borderWidth: hairline,
      borderColor: c.hairlineStrong,
      backgroundColor: c.bg,
    },
    chipOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    chipText: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fg,
    },
    // Weight, not just colour: the chosen aisle chip has to stay readable as
    // chosen in greyscale, so the fill is backed by a heavier face.
    chipTextOn: { color: c.fgOnAccent, fontFamily: fontFamily.sansSemibold },
    chipAdd: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s1,
    },
    chipAddText: { color: c.fgMuted },

    aisleInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s3,
      marginTop: space.s3,
    },
    aisleInput: { flex: 1 },
    aisleAddBtn: {
      minHeight: target.min,
      paddingHorizontal: space.s5,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: c.inkButton,
      borderRadius: radius.md,
    },
    aisleAddDisabled: { opacity: 0.4 },
    aisleAddText: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.inkButtonText,
    },

    divider: {
      borderTopWidth: hairline,
      borderTopColor: c.hairline,
      marginTop: space.s6,
    },
    actions: {
      flexDirection: 'row',
      gap: space.s4,
      marginTop: space.s5,
    },
    actionBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space.s2,
      minHeight: 52,
      paddingHorizontal: space.s4,
      borderRadius: radius.md,
      borderWidth: hairline,
    },
    actionBtnText: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
    },
    usualBtn: {
      backgroundColor: c.bgSubtle,
      borderColor: c.hairlineStrong,
    },
    usualBtnOn: {
      backgroundColor: c.accentBg,
      borderColor: c.accent,
    },
    usualBtnTextOn: { color: c.accent },
    removeBtn: {
      backgroundColor: c.dangerBg,
      borderColor: c.danger,
    },
    removeBtnText: { color: c.danger },
  });
}
