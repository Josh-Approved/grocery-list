/**
 * What happens to an invite: it opens a list this phone is already on, or it
 * asks. Nothing is joined, sent or merged before the person says yes.
 *
 * The share-link intake (sync/shareIntake.ts) turns a link into something to
 * open. For a list that isn't here yet, that is the question.
 */

import { CommonActions, type NavigationState } from '@react-navigation/native';
import type { GroceryList } from '../data/list';
import { isValidShareSecret } from '../sync/share';

/** Marks a target that is a question about a key, not the id of a list. */
const ASK = 'ask:';

/** What an invite leads to, or null when it can't work. Changes nothing. */
export function inviteTarget(secret: string, lists: GroceryList[]): string | null {
  const here = lists.find((l) => l.shareIdentity?.secret === secret);
  if (here) return here.id;
  return isValidShareSecret(secret) ? ASK + secret : null;
}

/** The key to ask about, or null when the target is a list on this phone. */
export function askAbout(target: string): string | null {
  return target.startsWith(ASK) ? target.slice(ASK.length) : null;
}

/** Leave the question and everything opened over the home screen, and show the
 *  list, so that Back leads home. */
export function openListOverHome(listId: string) {
  return (state: Readonly<NavigationState>) =>
    CommonActions.reset({
      index: 1,
      routes: [state.routes[0], { name: 'ListDetail', params: { listId } }],
    } as Parameters<typeof CommonActions.reset>[0]);
}
