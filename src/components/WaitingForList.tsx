/**
 * What a list that was just joined says until it arrives. A copy waits for this
 * phone for about three weeks; when nobody has opened the list for longer,
 * there is nothing to fetch, and the person is told what helps.
 */

import React, { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useChannelStatus } from '../sync/status';
import { t } from '../i18n';
import { useTheme, fontFamily, type as ty } from '../theme';

/** Connected this long with nothing arriving: it won't come by itself. */
export const QUIET_AFTER_MS = 30_000;

export function WaitingForList({ secret }: { secret: string }) {
  const { c } = useTheme();
  const { connected } = useChannelStatus(secret);
  const [quiet, setQuiet] = useState(false);

  useEffect(() => {
    if (!connected) return;
    const id = setTimeout(() => setQuiet(true), QUIET_AFTER_MS);
    return () => clearTimeout(id);
  }, [connected]);

  return (
    <Text style={[s.text, { color: c.fgMuted }]} accessibilityLiveRegion="polite">
      {t(quiet ? 'join.quiet' : 'join.waiting')}
    </Text>
  );
}

const s = StyleSheet.create({
  text: { ...ty.base, fontFamily: fontFamily.sans, textAlign: 'center' },
});
