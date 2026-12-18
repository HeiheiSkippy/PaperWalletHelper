import { useCallback, useRef, useState } from 'react';
import {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';

// Under a pixel's rounding, so the last line must be in view.
const SLACK = 2;

// The same height can come back a fraction apart from layout and scroll events.
const moved = (a: number, b: number) => Math.abs(a - b) > SLACK;

// Whether the end of a scroll view has been in view. Once seen it stays seen
// while scrolling back up. When the view or its content changes size (rotation,
// font scale, more content) the old scroll offset may no longer be true, so it
// holds only if everything fits, until a scroll event shows the end again.
// Nothing counts before both sizes are known.
export function useReadToEnd(): {
  atEnd: boolean;
  scroll: {
    onLayout: (e: LayoutChangeEvent) => void;
    onContentSizeChange: (w: number, h: number) => void;
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  };
} {
  const [atEnd, setAtEnd] = useState(false);
  const box = useRef(0);
  const content = useRef(0);
  const offset = useRef(0);

  // fresh: offset comes from the same event as the sizes.
  const check = useCallback((resized: boolean, fresh: boolean) => {
    if (box.current <= 0 || content.current <= 0) {
      setAtEnd(false);
      return;
    }
    const seen = (fresh ? offset.current : 0) + box.current >= content.current - SLACK;
    if (resized) {
      setAtEnd(seen);
    } else if (seen) {
      setAtEnd(true);
    }
  }, []);

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = e.nativeEvent.layout.height;
      const resized = moved(h, box.current);
      box.current = h;
      check(resized, false);
    },
    [check],
  );
  const onContentSizeChange = useCallback(
    (_w: number, h: number) => {
      const resized = moved(h, content.current);
      content.current = h;
      check(resized, false);
    },
    [check],
  );
  // No scrollEventThrottle on the view: Android drops the last event of a fast
  // scroll with it.
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
      const resized =
        moved(layoutMeasurement.height, box.current) ||
        moved(contentSize.height, content.current);
      box.current = layoutMeasurement.height;
      content.current = contentSize.height;
      offset.current = contentOffset.y;
      check(resized, true);
    },
    [check],
  );

  return { atEnd, scroll: { onLayout, onContentSizeChange, onScroll } };
}
