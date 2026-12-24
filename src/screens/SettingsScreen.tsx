/**
 * Settings / About — the one known-shape destination (canon § Settings /
 * About). App-specific settings sit above the About block; the canonical
 * entries (support, feedback, review, privacy, source, version, the stamp) are
 * the floor, not the ceiling.
 */

import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ChevronLeft,
  HandHeart,
  Mail,
  Star,
  Shield,
  Code2,
  Library,
  Upload,
  Download,
} from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../App';
import { useListsStore } from '../store/lists';
import { useKitsStore } from '../store/kits';
import { exportLists, pickAndParseLists, type ImportFile } from '../lib/transfer';
import { AboutRow } from '../components/AboutRow';
import { Wordmark } from '../components/Wordmark';
import { LanguageSetting } from '../components/LanguageSetting';
import { SiriSetting } from '../components/SiriSetting';
import { isSiriSupported } from '../siri';
import TipJarSheet from '../components/TipJarSheet';
import { TIP_PRODUCT_IDS } from '../constants/tipProducts';
import { t } from '../i18n';
import {
  APP_NAME,
  TIP_JAR_ENABLED,
  PRIVACY_URL,
  REPO_URL,
  STUDIO_URL,
  openReview,
  openUrl,
  versionLabel,
} from '../lib/links';
import {
  useTheme,
  fontFamily,
  space,
  target,
  type as ty,
  type Colors,
  AppearanceToggle,
} from '../theme';
import { boundedContent } from '../theme';
import { useFeedback } from '../feedback/FeedbackProvider';

/** What an import did, one sentence per line. */
function importSummary(
  file: ImportFile,
  addedLists: number,
  kits: { added: number; alreadyHere: number }
): string {
  if (file.outcome === 'cancelled') return t('settings.nothingImported');
  if (file.outcome === 'unreadable') return t('settings.couldntRead');

  const count = (n: number, key: string) =>
    t(`settings.${key}${n === 1 ? 'One' : 'Other'}`, { count: n });
  const lines: string[] = [];
  if (addedLists > 0 && kits.added > 0) {
    lines.push(
      t('settings.addedBoth', {
        lists: count(addedLists, 'countLists'),
        kits: count(kits.added, 'countKits'),
      })
    );
  } else if (addedLists > 0) {
    lines.push(count(addedLists, 'addedLists'));
  } else if (kits.added > 0) {
    lines.push(count(kits.added, 'addedKits'));
  }
  if (kits.alreadyHere > 0) {
    lines.push(
      lines.length === 0 && !file.leftOut
        ? t('settings.allHere')
        : count(kits.alreadyHere, 'kitsHere')
    );
  }
  if (lines.length === 0) {
    return t(file.leftOut ? 'settings.couldntRead' : 'settings.emptyFile');
  }
  if (file.leftOut) lines.push(t('settings.partlyRead'));
  return lines.join('\n');
}

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

export default function SettingsScreen({ navigation }: Props) {
  const { c } = useTheme();
  const s = makeStyles(c);
  const { open: openFeedback } = useFeedback();
  const lists = useListsStore((st) => st.lists);
  const importLists = useListsStore((st) => st.importLists);
  const kits = useKitsStore((st) => st.kits);
  const importKits = useKitsStore((st) => st.importKits);
  const [status, setStatus] = useState<string | null>(null);
  const [tipVisible, setTipVisible] = useState(false);
  const siriSupported = React.useMemo(() => isSiriSupported(), []);

  const onExport = useCallback(() => {
    exportLists(lists, kits).catch(() => setStatus(t('settings.couldntExport')));
  }, [lists, kits]);

  const onImport = useCallback(async () => {
    try {
      const file = await pickAndParseLists(lists.map((l) => l.name));
      const addedLists = importLists(file.lists);
      setStatus(importSummary(file, addedLists, importKits(file.kits)));
    } catch {
      setStatus(t('settings.couldntRead'));
    }
  }, [lists, importLists, importKits]);

  return (
    <SafeAreaView style={s.safe} edges={['top', 'left', 'right', 'bottom']}>
      <View style={s.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          style={({ pressed }) => [s.iconBtn, pressed && s.pressed]}
        >
          <ChevronLeft size={24} color={c.fg} strokeWidth={1.5} />
        </Pressable>
        <Text style={s.title}>{t('settings.title')}</Text>
        <View style={s.iconBtn} />
      </View>

      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.sectionLabel} accessibilityRole="header">{t('settings.appearance')}</Text>
        <AppearanceToggle />

        <Text style={s.sectionLabel} accessibilityRole="header">{t('settings.language')}</Text>
        <LanguageSetting />

        {siriSupported && (
          <>
            <Text style={s.sectionLabel} accessibilityRole="header">{t('settings.siri')}</Text>
            <Text style={s.status}>{t('settings.siriHint')}</Text>
            <SiriSetting />
          </>
        )}

        <Text style={s.sectionLabel} accessibilityRole="header">{t('settings.yourData')}</Text>
        <AboutRow label={t('settings.exportLists')} icon={Upload} onPress={onExport} />
        <AboutRow label={t('settings.importLists')} icon={Download} onPress={onImport} />
        {status ? (
          <Text style={s.status} accessibilityLiveRegion="polite">
            {status}
          </Text>
        ) : null}

        <Text style={s.sectionLabel} accessibilityRole="header">{t('settings.about')}</Text>
        {TIP_JAR_ENABLED && <AboutRow label={t('about.support')} icon={HandHeart} onPress={() => setTipVisible(true)} />}
        <AboutRow label={t('about.feedback')} icon={Mail} onPress={() => openFeedback()} />
        <AboutRow label={t('about.review')} icon={Star} onPress={openReview} />
        <AboutRow label={t('about.privacy')} icon={Shield} onPress={() => openUrl(PRIVACY_URL)} />
        <AboutRow label={t('about.source')} icon={Code2} onPress={() => openUrl(REPO_URL)} />
        <AboutRow label={t('about.acknowledgements')} icon={Library} onPress={() => navigation.navigate('Acknowledgements')} />
        <AboutRow label={t('about.version')} value={versionLabel()} />

        <View style={s.stamp}>
          <Wordmark />
          <Text style={s.stampLine}>{t('about.oneLiner')}</Text>
          <Pressable
            onPress={() => openUrl(STUDIO_URL)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('about.learnMore')}
            accessibilityHint={t('settings.learnMoreA11y')}
          >
            <Text style={s.learnMore}>{t('about.learnMore')}</Text>
          </Pressable>
        </View>
      </ScrollView>
      {tipVisible && (
        <TipJarSheet
          visible
          onDismiss={() => setTipVisible(false)}
          productIds={TIP_PRODUCT_IDS}
        />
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
      paddingHorizontal: space.s4,
      paddingVertical: space.s3,
    },
    title: {
      ...ty.md,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
    },
    iconBtn: {
      width: target.min,
      height: target.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    content: { ...boundedContent, paddingBottom: space.s9 },
    sectionLabel: {
      ...ty.xs,
      fontFamily: fontFamily.sansSemibold,
      color: c.fgMuted,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      paddingHorizontal: space.s6,
      paddingTop: space.s7,
      paddingBottom: space.s3,
    },
    status: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      paddingHorizontal: space.s6,
      paddingTop: space.s4,
    },
    stamp: {
      alignItems: 'center',
      paddingHorizontal: space.s7,
      paddingTop: space.s9,
      gap: space.s3,
    },
    stampLine: {
      ...ty.sm,
      fontFamily: fontFamily.sans,
      color: c.fgMuted,
      textAlign: 'center',
    },
    learnMore: {
      ...ty.sm,
      fontFamily: fontFamily.sansSemibold,
      color: c.fg,
      paddingVertical: space.s2,
    },
  });
}
