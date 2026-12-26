// What every page stands in: its sources kept loading, its own stylesheet, the notice of what is not answering, and its views.
import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from "react";
import {useSearchParams} from "react-router";
import {type Data, type Defs, type Page, type Source, useAppSelector, watch} from "./store";
import {LOGIN, WAITING, ago, now} from "./site";
import {WIDE, useWide} from "./hooks";

const Shown = createContext<Page<Defs> | null>(null);

// While Authentik still knows the browser, opening the page again renews the login without a question. So the
// page does that by itself, unless it just did and that did not help, or someone is typing.
const TRIED = "login-tried", PAUSE = 5000, AGAIN = 300;
function Login(){
  const [auto] = useState(() => now() - +(sessionStorage.getItem(TRIED) || 0) > AGAIN);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => {
      if (document.hidden || document.activeElement?.matches("input")) return;
      clearInterval(t); sessionStorage.setItem(TRIED, String(now())); location.reload();
    }, PAUSE);
    return () => clearInterval(t);
  }, [auto]);
  return <div>{LOGIN}. {auto && "Logging in again by itself. "}<a href="">Log in {auto ? "now" : "again"}</a></div>;
}
function Errors({names}: {names: string[]}){
  const {errors, loaded} = useAppSelector(s => s.sources), why: Record<string, string[]> = {};
  for (const n of names) if (errors[n]) (why[errors[n]] ||= []).push(n);
  const old = (ns: string[]) => { const seen = ns.filter(n => loaded[n]); return seen.length ? ` Showing data from ${ago(Math.min(...seen.map(n => loaded[n])))}.` : ""; };
  return <div id="err" role="status" hidden={!Object.keys(why).length}>
    {why[LOGIN] ? <Login/> : Object.entries(why).map(([m, ns]) => WAITING.includes(m)
      ? <div key={m} className="soft"><i/><span>Waiting for <b>{ns.join(", ")}</b>: {m}.{old(ns)}</span></div>
      : <div key={m}><b>{ns.join(", ")}</b>: {m}.{old(ns)} Trying again by itself.</div>)}
  </div>;
}

function Watch({s}: {s: Source<any>}){ useEffect(() => watch(s), [s]); return null; }
function Load(){
  const {sources, only} = useContext(Shown)!, {view} = useView(), wide = useWide();
  return <>{Object.entries(sources).map(([k, s]) => (wide || !only[k] || only[k] === view) && <Watch key={s.id} s={s}/>)}</>;
}

// css: the page's own stylesheet, there only while the page is.
export function PageRoot<D extends Defs>({page, css, children}: {page: Page<D>; css: string; children: ReactNode}){
  return <Shown value={page}><Load/><style>{css}</style><Errors names={Object.values(page.sources).map(s => s.name)}/><div id="page">{children}</div></Shown>;
}

export const useData = <D extends Defs>(p: Page<D>) => useAppSelector(p.select);
// Redraws only when the part picked changes.
export const usePick = <D extends Defs, R>(p: Page<D>, pick: (s: Data<D>) => R) => useAppSelector(s => pick(p.select(s)));
// When each source last answered, by its name.
export const useLoaded = () => useAppSelector(s => s.sources.loaded);

// view: what a phone shows; a wide screen shows everything. It is in the address, as ?view=, unless it is home.
// showView's at: the card to bring into view. Without one a view opens at its top, and the view that is open already moves to its own start.
export function useView(){
  const page = useContext(Shown)!, [params, setParams] = useSearchParams(), asked = params.get("view") || "", home = page.views[0];
  const view = page.views.includes(asked) ? asked : home;
  const showView = useCallback((to: string, at?: string) => {
    const same = to === view && !WIDE.matches;
    setParams(p => { if (to === home) p.delete("view"); else p.set("view", to); return p; }, {replace: true, preventScrollReset: true});
    if (WIDE.matches || at || same) setTimeout(() => document.getElementById(at || `part-${to}`)?.scrollIntoView({behavior: "smooth"}), 50);   // once the view is drawn
    else scrollTo(0, 0);
  }, [view, home, setParams]);
  return {view, home, showView};
}
