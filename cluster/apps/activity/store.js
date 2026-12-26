// State for the Activity page: one object, and hooks that redraw only the components whose part of it changed.
// The helpers used without an import (poll, prom, dur, ago...) are site.js's, which the other pages share.
import {useState, useEffect, useLayoutEffect, useRef} from "./preact.js";

const VIEWS = ["now", "changes", "day", "images"], asked = new URLSearchParams(location.search).get("view");
let state = {
  view:VIEWS.includes(asked) ? asked : "now",   // what a phone shows; a wide screen shows everything
  errors:{}, prom:null, cpu:null, downloads:null, cache:null, watching:null, flux:null, commits:null, runs:null, builds:null
};
const watchers = new Set();
export function setState(patch){ state = {...state, ...patch}; for (const w of [...watchers]) w(); }

export function useStore(pick){
  const [, redraw] = useState(0), value = pick(state), last = useRef(); last.current = {pick, value};
  useLayoutEffect(() => {
    const check = () => { if (!Object.is(last.current.pick(state), last.current.value)) redraw(n => n + 1); };
    watchers.add(check); check();
    return () => watchers.delete(check);
  }, []);
  return value;
}
const whole = s => s;
export const useAll = () => useStore(whole);

// Loads a source into its key for as long as the page is open. site.js's poll does the retries and the banner.
export const source = (name, key, load, every) =>
  poll(name, async () => setState({[key]:await load()}), every, () => setState({errors:{...errors}}));

export function showView(view){
  const u = new URL(location.href);
  if (view === "now") u.searchParams.delete("view"); else u.searchParams.set("view", view);
  history.replaceState(null, "", u); setState({view});
  if (WIDE.matches) document.getElementById(`part-${view}`).scrollIntoView({behavior:"smooth"}); else scrollTo(0, 0);
}

// True on a wide screen, where the page shows everything at once. The width is activity.css's too.
const WIDE = matchMedia("(min-width:861px)");
export function useWide(){
  const [wide, set] = useState(WIDE.matches);
  useEffect(() => { const on = e => set(e.matches); WIDE.addEventListener("change", on); return () => WIDE.removeEventListener("change", on); }, []);
  return wide;
}
// Redraws every second, for elapsed times.
export function useTick(){
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) tick(n => n + 1); }, 1000); return () => clearInterval(t); }, []);
}
// An element's width, 0 while it is hidden, so a chart draws itself again when its view opens.
export function useWidth(){
  const ref = useRef(), [width, set] = useState(0);
  useLayoutEffect(() => { set(ref.current.clientWidth); const o = new ResizeObserver(([e]) => set(Math.floor(e.contentRect.width))); o.observe(ref.current); return () => o.disconnect(); }, []);
  return [ref, width];
}
