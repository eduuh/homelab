// What components ask of the screen and the clock.
import {useEffect, useLayoutEffect, useRef, useState} from "react";

// True on a wide screen, where the page shows everything at once. The width is page.css's too.
export const WIDE = matchMedia("(min-width:861px)");
export function useWide(){
  const [wide, set] = useState(WIDE.matches);
  useEffect(() => { const on = (e: MediaQueryListEvent) => set(e.matches); WIDE.addEventListener("change", on); return () => WIDE.removeEventListener("change", on); }, []);
  return wide;
}
// Redraws every second, for elapsed times.
export function useTick(){
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) tick(n => n + 1); }, 1000); return () => clearInterval(t); }, []);
}
// What a card says before its first data arrives.
export const waiting = (errors: Record<string, string>, ...names: string[]) => { const bad = names.filter(n => errors[n]); return bad.length ? `No data: ${bad.join(", ")} did not answer` : "Waiting for data"; };
// An element's width, 0 while it is hidden, so a chart draws itself again when its view opens.
export function useWidth<E extends Element = HTMLDivElement>(){
  const ref = useRef<E>(null), [width, set] = useState(0);
  useLayoutEffect(() => { const el = ref.current!; set(el.clientWidth); const o = new ResizeObserver(([e]) => set(Math.floor(e.contentRect.width))); o.observe(el); return () => o.disconnect(); }, []);
  return [ref, width] as const;
}
