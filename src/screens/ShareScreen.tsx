/**
 * Share a list — the entire pairing UX.
 *
 * Person 1: a QR + a link, sent however they like. Person 2: scan it or tap
 * it. No account, no sign-up, ever. After this one handshake the two devices
 * stay synced forever (the link is just the introduction).
 *
 * Opening this screen sends nothing. A list is shared, and goes out, on Send
 * link, Copy or Show the code. From then on the screen also says what is known
 * about who is on it and which kits are.
 */

import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  AccessibilityInfo,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import * as Clipboard from 'expo-clipboard';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { X, Share2, ScanLine, Copy, QrCode } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../App';
import { useListsStore } from '../store/lists';
import { useKitsStore } from '../store/kits';
import { kitsForList, sharedSecret } from '../store/kitPlaces';
import { buildShareLink, parseShareLink } from '../sync/share';
import { useChannelStatus } from '../sync/status';
import { relativeAgo } from '../lib/relativeAgo';
import { useOlderPhone } from '../components/useOlderPhone';
import { ValueRow } from '../components/ValueRow';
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

  const lists = useListsStore((st) => st.lists);
  const list = lists.find((l) => l.id === listId);
  const kits = useKitsStore((st) => st.kits);
  const shareList = useListsStore((st) => st.shareList);

  const [scanning, setScanning] = useState(false);
  const [badCode, setBadCode] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  // Only what the list already has: looking at this screen shares nothing.
  const secret = list ? sharedSecret(list) : undefined;
  const link = secret ? buildShareLink(secret) : '';
  const { lastReceivedAt } = useChannelStatus(secret);
  const olderPhone = useOlderPhone(secret);
  const kitCount = secret ? kitsForList(kits, lists, listId).here.length : 0;
  const [copied, setCopied] = useState(false);

  /** Shares the list, if it isn't yet, and gives its link. */
  const takeLink = useCallback(() => {
    const made = shareList(listId);
    return made ? buildShareLink(made) : null;
  }, [shareList, listId]);

  const onSend = useCallback(() => {
    const message = takeLink();
    if (message) Share.share({ message }).catch(() => {});
  }, [takeLink]);

  const onCopy = useCallback(async () => {
    const made = takeLink();
    if (!made) return;
    try {
      await Clipboard.setStringAsync(made);
    } catch {
      return;
    }
    setCopied(true);
    AccessibilityInfo.announceForAccessibility(t('share.copied'));
  }, [takeLink]);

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
          {scanning ? t('share.scanCode') : t(secret ? 'share.title' : 'share.shareThis')}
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
            <View
              style={s.qrCard}
              accessible
              accessibilityRole="image"
              accessibilityLabel={t('share.qrA11y')}
            >
              <QRCode value={link} size={216} backgroundColor="#FFFFFF" />
            </View>
          ) : (
            <Pressable
              onPress={takeLink}
              accessibilityRole="button"
              accessibilityLabel={t('share.showCode')}
              style={({ pressed }) => [s.showCode, pressed && s.pressed]}
            >
              <QrCode size={24} color={c.fg} strokeWidth={1.5} />
              <Text style={s.ghostText}>{t('share.showCode')}</Text>
            </Pressable>
          )}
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
            onPress={onCopy}
            accessibilityRole="button"
            accessibilityLabel={t(copied ? 'share.copied' : 'share.copy')}
            style={({ pressed }) => [s.ghostBtn, pressed && s.pressed]}
          >
            <Copy size={18} color={c.fg} strokeWidth={1.5} />
            <Text style={s.ghostText}>{t(copied ? 'share.copied' : 'share.copy')}</Text>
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

          {secret ? (
            <View style={s.section}>
              <Text style={s.sectionTitle} accessibilityRole="header">
                {t('share.onThisList')}
              </Text>
              <Text style={s.sectionText}>
                {lastReceivedAt == null
                  ? t('detail.sync.partnerNever')
                  : t('detail.sync.partnerSeen', { when: relativeAgo(lastReceivedAt, Date.now()) })}
              </Text>
              {olderPhone ? <Text style={s.warning}>{t('share.oldPhoneKits')}</Text> : null}
              <ValueRow
                label={t('share.kitsRow')}
                value={String(kitCount)}
                onPress={() => navigation.navigate('ListKits', { listId })}
              />
              <Text style={s.sectionText}>{t('share.noNames')}</Text>
            </View>
          ) : null}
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
    showCode: {
      alignSelf: 'stretch',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space.s3,
      paddingVertical: space.s7,
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      borderWidth: hairline,
      borderColor: c.hairline,
    },
    section: { alignSelf: 'stretch', gap: space.s3 },
    sectionTitle: { ...ty.base, fontFamily: fontFamily.sansSemibold, color: c.fg },
    sectionText: { ...ty.sm, fontFamily: fontFamily.sans, color: c.fgMuted },
    warning: { ...ty.sm, fontFamily: fontFamily.sans, color: c.fg },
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
