/**
 * "Join this list?" — the question an invite asks, whether it was tapped or
 * scanned. Until the yes nothing is joined or sent, and a no leaves the link
 * working for later. A sheet over whatever was on screen.
 */

import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../App';
import { useSheetBottom } from '../components/Dialogs';
import { useFocusOnOpen } from '../components/useFocusOnOpen';
import { useListsStore } from '../store/lists';
import { openListOverHome } from '../navigation/invites';
import { t } from '../i18n';
import { useTheme, fontFamily, space, radius, target, type as ty, hairline, type Colors } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'JoinList'>;

/** From this text size on, two buttons side by side no longer fit. */
const BIG_TEXT = 1.5;

export default function JoinListScreen({ route, navigation }: Props) {
  const { secret } = route.params;
  const { c } = useTheme();
  const s = makeStyles(c);
  const { fontScale, height } = useWindowDimensions();
  const stacked = fontScale >= BIG_TEXT;
  const sheetBottom = useSheetBottom();
  const joinShared = useListsStore((st) => st.joinShared);

  const title = useFocusOnOpen();

  const notNow = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  const join = () => {
    const listId = joinShared(secret);
    if (listId) navigation.dispatch(openListOverHome(listId, secret));
    else notNow();
  };

  return (
    <View style={s.wrap}>
      <Pressable
        style={s.scrim}
        onPress={notNow}
        accessibilityRole="button"
        accessibilityLabel={t('common.close')}
      />
      <View style={[s.sheet, { paddingBottom: sheetBottom, maxHeight: height * 0.9 }]}>
        <ScrollView showsVerticalScrollIndicator={false}>
          <Text ref={title} style={s.title} accessibilityRole="header">
            {t('join.title')}
          </Text>
          <Text style={s.body}>{t('join.body')}</Text>
          <Text style={s.body}>{t('join.check')}</Text>
        </ScrollView>
        <View style={[s.actions, stacked && s.actionsStacked]}>
          <Pressable
            onPress={notNow}
            accessibilityRole="button"
            accessibilityLabel={t('join.notNow')}
            style={({ pressed }) => [s.btn, !stacked && s.flex, pressed && s.pressed]}
          >
            <Text style={s.btnText}>{t('join.notNow')}</Text>
          </Pressable>
          <Pressable
            onPress={join}
            accessibilityRole="button"
            accessibilityLabel={t('join.button')}
            style={({ pressed }) => [s.btn, s.primary, !stacked && s.flex, pressed && s.pressed]}
          >
            <Text style={[s.btnText, s.primaryText]}>{t('join.button')}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    wrap: { flex: 1, justifyContent: 'flex-end' },
    flex: { flex: 1 },
    pressed: { opacity: 0.6 },
    scrim: { ...StyleSheet.absoluteFill, backgroundColor: c.bgScrim },
    sheet: {
      backgroundColor: c.bgElevated,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: hairline,
      borderColor: c.hairline,
      paddingHorizontal: space.s6,
      paddingTop: space.s6,
    },
    title: { ...ty.md, fontFamily: fontFamily.sansSemibold, color: c.fg, marginBottom: space.s3 },
    body: { ...ty.base, fontFamily: fontFamily.sans, color: c.fgMuted, marginBottom: space.s4 },
    actions: { flexDirection: 'row', gap: space.s4, marginTop: space.s3 },
    actionsStacked: { flexDirection: 'column-reverse' },
    btn: {
      minHeight: target.min,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.s4,
      paddingVertical: space.s3,
      borderRadius: radius.md,
      borderWidth: hairline,
      borderColor: c.hairlineStrong,
    },
    btnText: { ...ty.base, fontFamily: fontFamily.sansSemibold, color: c.fg, textAlign: 'center' },
    primary: { backgroundColor: c.inkButton, borderColor: c.inkButton },
    primaryText: { color: c.inkButtonText },
  });
}
