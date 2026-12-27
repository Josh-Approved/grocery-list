import { useEffect, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, type Text } from 'react-native';

/** Long enough for a sheet to settle. Sooner, and the screen reader stays on
 *  what is under it. */
const SETTLE_MS = 400;

/** Put the ref on a sheet's title: a screen reader starts reading there. */
export function useFocusOnOpen() {
  const title = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    const id = setTimeout(() => {
      if (title.current) AccessibilityInfo.sendAccessibilityEvent(title.current, 'focus');
    }, SETTLE_MS);
    return () => clearTimeout(id);
  }, []);
  return title;
}
