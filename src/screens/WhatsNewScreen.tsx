/**
 * "What changed in this update" — once, for someone who already shares a list.
 * A sheet over the home screen. Got it, Back and a tap outside all close it for
 * good; leaving it any other way (a tapped invite) shows it again next launch.
 */

import React, { useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../App';
import { useSheetBottom } from '../components/Dialogs';
import { useFocusOnOpen } from '../components/useFocusOnOpen';
import { useListsStore } from '../store/lists';
import { sharedListsOf } from '../store/kitPlaces';
import { whatsNewSeen } from '../store/whatsNew';
import { PRIVACY_URL, openUrl } from '../lib/links';
import { t } from '../i18n';
import { useTheme, fontFamily, space, radius, target, type as ty, hairline, type Colors } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'WhatsNew'>;

export default function WhatsNewScreen({ route, navigation }: Props) {
  const { kind } = route.params;
  const { c } = useTheme();
  const s = makeStyles(c);
  const { height } = useWindowDimensions();
  const sheetBottom = useSheetBottom();
  const list = useListsStore((st) => sharedListsOf(st.lists)[0]);
  const title = useFocusOnOpen();

  useEffect(
    () =>
      navigation.addListener('beforeRemove', (e) => {
        if (e.data.action.type !== 'RESET') void whatsNewSeen();
      }),
    [navigation]
  );

  const close = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };

  return (
    <View style={s.wrap}>
      <Pressable
        style={s.scrim}
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel={t('common.close')}
      />
      <View
        style={[s.sheet, { paddingBottom: sheetBottom, maxHeight: height * 0.9 }]}
        accessibilityViewIsModal
      >
        <ScrollView showsVerticalScrollIndicator={false}>
          <Text ref={title} style={s.title} accessibilityRole="header">
            {t('whatsNew.title')}
          </Text>
          <Text style={s.body}>
            {kind === 'one' && list
              ? t('whatsNew.kitsOne', { list: list.name })
              : t('whatsNew.kitsSeveral')}
          </Text>
          <Text style={s.body}>{t('whatsNew.oldPhones')}</Text>
          <Pressable
            onPress={() => openUrl(PRIVACY_URL)}
            accessibilityRole="link"
            accessibilityLabel={t('whatsNew.more')}
            style={({ pressed }) => [s.link, pressed && s.pressed]}
          >
            <Text style={s.linkText}>{t('whatsNew.more')}</Text>
          </Pressable>
        </ScrollView>
        <Pressable
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={t('common.gotIt')}
          style={({ pressed }) => [s.button, pressed && s.pressed]}
        >
          <Text style={s.buttonText}>{t('common.gotIt')}</Text>
        </Pressable>
      </View>
    </View>
  );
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
      paddingTop: space.s6,
    },
    title: { ...ty.md, fontFamily: fontFamily.sansSemibold, color: c.fg, marginBottom: space.s3 },
    body: { ...ty.base, fontFamily: fontFamily.sans, color: c.fgMuted, marginBottom: space.s4 },
    link: { minHeight: target.min, justifyContent: 'center' },
    linkText: { ...ty.base, fontFamily: fontFamily.sansSemibold, color: c.fg },
    button: {
      minHeight: target.min,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.s4,
      paddingVertical: space.s3,
      marginTop: space.s3,
      borderRadius: radius.md,
      backgroundColor: c.inkButton,
    },
    buttonText: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.inkButtonText,
      textAlign: 'center',
    },
  });
}
