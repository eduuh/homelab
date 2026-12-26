// State for a page: one object, and hooks that redraw only the components whose part of it changed.
// The helpers used without an import (poll, prom, dur, ago...) are site.js's.
import {useState, useEffect, useLayoutEffect, useRef} from "./preact.js";

let state = {view:"", errors:{}}, views = [];
const watchers = new Set();
export function setState(patch){ state = {...state, ...patch}; for (const w of [...watchers]) w(); }

export const getState = () => state;
// A page calls this before its first render, with its views and an empty place for each source.
export function begin(names, empty){
  const asked = new URLSearchParams(location.search).get("view"); views = names;
  setState({...empty, home:names[0], view:names.includes(asked) ? asked : names[0]});   // what a phone shows; a wide screen shows everything
}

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

// at: the card to bring into view. Without one a view opens at its top, and the view that is open already moves to its own start.
export function showView(view, at){
  const u = new URL(location.href);
  if (view === views[0]) u.searchParams.delete("view"); else u.searchParams.set("view", view);
  const same = view === state.view && !WIDE.matches;
  history.replaceState(null, "", u); setState({view});
  if (WIDE.matches || at || same) setTimeout(() => document.getElementById(at || `part-${view}`)?.scrollIntoView({behavior:"smooth"}), 50);   // once the view is drawn
  else scrollTo(0, 0);
}

// True on a wide screen, where the page shows everything at once. The width is page.css's too.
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
// What a card says before its first data arrives.
export const waiting = (errors, ...names) => { const bad = names.filter(n => errors[n]); return bad.length ? `No data: ${bad.join(", ")} did not answer` : "Waiting for data"; };
// An element's width, 0 while it is hidden, so a chart draws itself again when its view opens.
export function useWidth(){
  const ref = useRef(), [width, set] = useState(0);
  useLayoutEffect(() => { set(ref.current.clientWidth); const o = new ResizeObserver(([e]) => set(Math.floor(e.contentRect.width))); o.observe(ref.current); return () => o.disconnect(); }, []);
  return [ref, width];
}
