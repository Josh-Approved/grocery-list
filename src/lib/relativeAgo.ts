import { t } from '../i18n';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** "just now" / "3 min ago" / "3 h ago" / "2 days ago" — coarse on purpose. */
export function relativeAgo(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MIN) return t('detail.sync.justNow');
  if (d < HOUR) return t('detail.sync.minutesAgo', { n: Math.floor(d / MIN) });
  if (d < DAY) return t('detail.sync.hoursAgo', { n: Math.floor(d / HOUR) });
  const days = Math.floor(d / DAY);
  return days === 1 ? t('detail.sync.dayAgo') : t('detail.sync.daysAgo', { n: days });
}
