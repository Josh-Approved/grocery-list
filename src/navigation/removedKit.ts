/** A kit that someone else deleted while it was open: the Kits screen it goes
 *  back to says so, with Undo. */

import { create } from 'zustand';

export const useRemovedKitStore = create<{ removed: { key: string; name: string } | null }>()(
  () => ({ removed: null })
);
