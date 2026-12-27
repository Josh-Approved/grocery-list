/**
 * Share a list — the entire pairing UX.
 *
 * Person 1: a QR + a link, sent however they like. Person 2: scan it or tap
 * it. No account, no sign-up, ever. After this one handshake the two devices
 * stay synced forever (the link is just the introduction).
 */

import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { X, Share2, ScanLine } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../App';
import { useListsStore } from '../store/lists';
import { buildShareLink, parseShareLink } from '../sync/share';
import { askAbout, inviteTarget } from '../navigation/invites';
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

type Props = NativeStackScreenProps<RootStackParamList, 'Share'>;

export default function ShareScreen({ route, navigation }: Props) {
  const { listId } = route.params;
  const { c } = useTheme();
  const s = makeStyles(c);

  const list = useListsStore((st) => st.lists.find((l) => l.id === listId));
  const shareList = useListsStore((st) => st.shareList);

  const [scanning, setScanning] = useState(false);
  const [badCode, setBadCode] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  const secret = list ? shareList(listId) : null;
  const link = secret ? buildShareLink(secret) : '';

  const onSend = useCallback(() => {
    if (link) Share.share({ message: link }).catch(() => {});
  }, [link]);

  // The camera reports a code it can see many times a second.
  const handled = useRef(false);
  const onScanned = useCallback(
    ({ data }: { data: string }) => {
      if (handled.current) return;
      const sec = parseShareLink(data);
      const target = sec && inviteTarget(sec, useListsStore.getState().lists);
      if (!target) {
        // Say so and keep looking: the right code may be the next one it sees.
        setBadCode(true);
        return;
      }
      handled.current = true;
      setScanning(false);
      const ask = askAbout(target);
      if (ask === null) navigation.replace('ListDetail', { listId: target });
      else navigation.navigate('JoinList', { secret: ask });
    },
    [navigation]
  );

  const startScan = useCallback(async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) return;
    }
    handled.current = false;
    setBadCode(false);
    setScanning(true);
  }, [permission, requestPermission]);

  return (
    <SafeAreaView style={s.safe} edges={['top', 'left', 'right', 'bottom']}>
      <View style={s.header}>
        <Text style={s.title} accessibilityRole="header">
          {scanning ? t('share.scanCode') : t('share.shareThis')}
        </Text>
        <Pressable
          onPress={() =>
            scanning ? setScanning(false) : navigation.goBack()
          }
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={({ pressed }) => [s.iconBtn, pressed && s.pressed]}
        >
          <X size={22} color={c.fg} strokeWidth={1.5} />
        </Pressable>
      </View>

      {scanning ? (
        <View style={s.scanWrap}>
          <CameraView
            style={s.camera}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={onScanned}
          />
          <Text style={s.hint} accessibilityLiveRegion="polite">
            {badCode ? t('share.badCode') : t('share.scanHint')}
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={s.body}>
          <View style={s.words}>
            <Text style={s.lead}>
              {t('share.leadBefore')}{' '}
              <Text style={s.leadStrong}>{list?.name ?? t('share.thisList')}</Text>
              {t('share.leadAfter')}
            </Text>
            <Text style={s.kitsNote}>{t('share.kitsNote')}</Text>
          </View>
          {link ? (
            <View style={s.qrCard}>
              <QRCode value={link} size={216} backgroundColor="#FFFFFF" />
            </View>
          ) : null}
          <Pressable
            onPress={onSend}
            accessibilityRole="button"
            accessibilityLabel={t('share.sendLink')}
            style={({ pressed }) => [s.primaryBtn, pressed && s.pressed]}
          >
            <Share2 size={18} color={c.inkButtonText} strokeWidth={1.5} />
            <Text style={s.primaryText}>{t('share.sendLink')}</Text>
          </Pressable>
          <Pressable
            onPress={startScan}
            accessibilityRole="button"
            // Label is the visible words so Voice Control can match them; the
            // "list code" clarification moves to the hint.
            accessibilityLabel={t('share.scanInstead')}
            accessibilityHint={t('share.scanInsteadA11y')}
            style={({ pressed }) => [s.ghostBtn, pressed && s.pressed]}
          >
            <ScanLine size={18} color={c.fg} strokeWidth={1.5} />
            <Text style={s.ghostText}>{t('share.scanInstead')}</Text>
          </Pressable>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.bg },
    pressed: { opacity: 0.6 },
    header: {
      ...boundedContent,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.s5,
      paddingVertical: space.s4,
    },
    title: {
      ...ty.md,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      flex: 1,
      marginRight: space.s3,
    },
    iconBtn: {
      flexShrink: 0,
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      ...boundedContent,
      flexGrow: 1,
      alignItems: 'center',
      paddingHorizontal: space.s7,
      paddingBottom: space.s6,
      gap: space.s6,
    },
    words: { marginTop: space.s4, gap: space.s3 },
    lead: {
      ...ty.base,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      textAlign: 'center',
    },
    kitsNote: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      textAlign: 'center',
    },
    leadStrong: { fontFamily: fontFamily.sansSemibold, color: c.fg },
    qrCard: {
      padding: space.s6,
      backgroundColor: '#FFFFFF',
      borderRadius: radius.lg,
      borderWidth: hairline,
      borderColor: c.hairline,
    },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space.s3,
      minHeight: target.min,
      paddingHorizontal: space.s7,
      backgroundColor: c.inkButton,
      borderRadius: radius.md,
      alignSelf: 'stretch',
    },
    primaryText: {
      ...ty.base,
      fontFamily: fontFamily.sansSemibold,
      color: c.inkButtonText,
    },
    ghostBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space.s3,
      minHeight: target.min,
    },
    ghostText: { ...ty.base, fontFamily: fontFamily.sans, color: c.fg },
    scanWrap: { flex: 1, alignItems: 'center', gap: space.s5 },
    camera: {
      width: '86%',
      aspectRatio: 1,
      borderRadius: radius.lg,
      overflow: 'hidden',
      marginTop: space.s5,
    },
    hint: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      textAlign: 'center',
      paddingHorizontal: space.s7,
    },
  });
}
