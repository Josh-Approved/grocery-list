import { channelId } from '../sync/crypto';
import { hasOlderPhone, usePhonesStore } from '../sync/phones';

/** Whether a phone with an older version of the app has lately used this list. */
export function useOlderPhone(secret: string | undefined): boolean {
  const phones = usePhonesStore((st) => st.phones);
  return secret ? hasOlderPhone(phones, channelId(secret), Date.now()) : false;
}
