/**
 * When to open the one-time "what changed" card: after an update, for someone
 * who shares a list, and only over the home screen.
 */

import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import type { RootStackParamList } from '../../App';
import { sharedListsOf } from '../store/kitPlaces';
import { useListsStore } from '../store/lists';
import { whatsNewToShow } from '../store/whatsNew';

const HOME = ['ListsTab', 'KitsTab'];

export async function showWhatsNew(
  navigation: NavigationContainerRefWithCurrent<RootStackParamList>
): Promise<void> {
  const kind = await whatsNewToShow();
  if (!kind || sharedListsOf(useListsStore.getState().lists).length === 0) return;
  // Something else is open, a list from a link perhaps: next launch, then.
  if (!navigation.isReady() || !HOME.includes(navigation.getCurrentRoute()?.name ?? '')) return;
  navigation.navigate('WhatsNew', { kind });
}
