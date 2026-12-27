/**
 * What happens to an invite: it opens a list this phone is already on, or it
 * asks. Nothing is joined, sent or merged before the person says yes.
 *
 * The share-link intake (sync/shareIntake.ts) turns a link into something to
 * open. For a list that isn't here yet, that is the question.
 */

import { CommonActions, StackActions, type NavigationState } from '@react-navigation/native';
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

type State = Readonly<NavigationState>;
type Routes = Parameters<typeof CommonActions.reset>[0];

/** The key a question on screen is about, or null for any other screen. */
const askedAbout = (route: State['routes'][number]): string | null =>
  route.name === 'JoinList' ? ((route.params as { secret?: string } | undefined)?.secret ?? null) : null;

/** Ask about a list. A question that is already there stays, under this one,
 *  until it has been answered too. The same list is asked about once. */
export function askToJoin(secret: string) {
  return (state: State) => {
    if (!state.routes.some((r) => askedAbout(r) === secret)) return StackActions.push('JoinList', { secret });
    const others = state.routes.filter((r) => askedAbout(r) !== secret);
    const same = state.routes.filter((r) => askedAbout(r) === secret).slice(-1);
    return CommonActions.reset({ index: others.length, routes: [...others, ...same] } as Routes);
  };
}

/** Leave the answered question and everything opened over the home screen, and
 *  show the list, so that Back leads home. Other questions still wait on top. */
export function openListOverHome(listId: string, secret: string) {
  return (state: State) => {
    const waiting = state.routes.filter((r) => askedAbout(r) !== null && askedAbout(r) !== secret);
    return CommonActions.reset({
      index: 1 + waiting.length,
      routes: [state.routes[0], { name: 'ListDetail', params: { listId } }, ...waiting],
    } as Routes);
  };
}
