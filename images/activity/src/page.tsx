// What every page stands in: its sources kept loading, its own stylesheet, the notice of what is not answering, and its views.
import {createContext, useCallback, useContext, useEffect, type ReactNode} from "react";
import {useSearchParams} from "react-router";
import {type Data, type Defs, type Page, useAppSelector, watch} from "./store";
import {LOGIN, WAITING, ago} from "./site";
import {WIDE} from "./hooks";

const Shown = createContext<Page<Defs> | null>(null);

function Errors({names}: {names: string[]}){
  const {errors, loaded} = useAppSelector(s => s.sources), why: Record<string, string[]> = {};
  for (const n of names) if (errors[n]) (why[errors[n]] ||= []).push(n);
  const old = (ns: string[]) => { const seen = ns.filter(n => loaded[n]); return seen.length ? ` Showing data from ${ago(Math.min(...seen.map(n => loaded[n])))}.` : ""; };
  return <div id="err" role="status" hidden={!Object.keys(why).length}>
    {why[LOGIN] ? <div>{LOGIN}. <a href="">Log in again</a></div> : Object.entries(why).map(([m, ns]) => WAITING.includes(m)
      ? <div key={m} className="soft"><i/><span>Waiting for <b>{ns.join(", ")}</b>: {m}.{old(ns)}</span></div>
      : <div key={m}><b>{ns.join(", ")}</b>: {m}.{old(ns)} Trying again by itself.</div>)}
  </div>;
}

// css: the page's own stylesheet, there only while the page is.
export function PageRoot<D extends Defs>({page, css, children}: {page: Page<D>; css: string; children: ReactNode}){
  useEffect(() => { const stop = Object.values(page.sources).map(watch); return () => stop.forEach(f => f()); }, [page]);
  return <Shown value={page}><style>{css}</style><Errors names={Object.values(page.sources).map(s => s.name)}/><div id="page">{children}</div></Shown>;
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
