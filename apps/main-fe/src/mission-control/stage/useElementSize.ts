import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

export interface ElementSize {
  width: number;
  height: number;
}

export interface MeasuredElement<TElement extends HTMLElement> {
  ref: RefObject<TElement | null>;
  size: ElementSize;
}

export function useElementSize<TElement extends HTMLElement>(): MeasuredElement<TElement> {
  const ref = useRef<TElement | null>(null);
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}
