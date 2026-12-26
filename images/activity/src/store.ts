// The one store. RTK Query keeps an entry per source, shared by every page that shows it, so moving
// between pages draws at once from what is already known and asks again behind it.
import {configureStore, createListenerMiddleware, createSelector, createSlice, type PayloadAction} from "@reduxjs/toolkit";
import {createApi, fakeBaseQuery, setupListeners} from "@reduxjs/toolkit/query/react";
import {useDispatch, useSelector} from "react-redux";
import {LOGIN, apart, now} from "./site";

export const api = createApi({
  baseQuery: fakeBaseQuery<string>(),
  endpoints: () => ({}),
  keepUnusedDataFor: 600,            // seconds a source stays known after its last page is left
});

// A source: something asked again every `every` ms for as long as a page that shows it is open. every can depend on
// what was last answered, to ask often only while something is happening.
// name is what the page calls it when it does not answer. A source two pages share is defined once.
export interface Source<T> { id: string; name: string; every: number | ((last: T | null) => number); load: () => Promise<T> }
const all = new Map<string, Source<any>>(), watched = new Map<string, number>();
// The endpoints are added by name as pages are loaded, so their types live in Source<T>, not in the api.
const endpoint = (id: string) => (api.endpoints as any)[id];
export function source<T>(id: string, name: string, load: () => Promise<T>, every: Source<T>["every"]): Source<T>{
  const s = {id, name, every, load};
  all.set(id, s);
  api.injectEndpoints({overrideExisting: true, endpoints: b => ({[id]: b.query<T, void>({
    queryFn: async () => { try { apart(); return {data: await load()}; } catch (e){ return {error: (e as Error).message}; } }})})});
  return s;
}

// Which sources answered and when, and what to say of those that did not. Keyed by the source's name.
const GRACE = 45;   // a pod restart takes about 30 s and is not worth a warning
interface Sources { loaded: Record<string, number>; failing: Record<string, {since: number; tries: number}>; errors: Record<string, string> }
const sources = createSlice({
  name: "sources",
  initialState: {loaded: {}, failing: {}, errors: {}} as Sources,
  reducers: {
    answered(s, {payload: {name, at}}: PayloadAction<{name: string; at: number}>){ s.loaded[name] = at; delete s.errors[name]; delete s.failing[name]; },
    failed(s, {payload: {name, message, at}}: PayloadAction<{name: string; message: string; at: number}>){
      const f = s.failing[name] ??= {since: at, tries: 0};
      f.tries++;
      if (!s.loaded[name] || at - f.since > GRACE || message === LOGIN) s.errors[name] = message;
    },
  },
});

// A source that fails is asked again sooner than its turn: after 5 s, then twice as long each time, up to a minute.
const listener = createListenerMiddleware();
listener.startListening({
  predicate: a => a.type.startsWith(`${api.reducerPath}/executeQuery/`),
  effect: async (a: any, {dispatch, getState, delay}) => {
    const s = all.get(a.meta.arg.endpointName);
    if (!s || a.meta.condition || a.meta.aborted) return;
    if (a.type.endsWith("/fulfilled")) dispatch(sources.actions.answered({name: s.name, at: now()}));
    if (!a.type.endsWith("/rejected")) return;
    dispatch(sources.actions.failed({name: s.name, message: String(a.payload ?? a.error?.message), at: now()}));
    const wait = Math.min(5000 * 2 ** ((getState() as RootState).sources.failing[s.name].tries - 1), 60000);
    if (wait >= turn(s)) return;
    await delay(wait);
    if (watched.get(s.id) && !document.hidden) dispatch(endpoint(s.id).initiate(undefined, {subscribe: false, forceRefetch: true}));
  },
});

export const store = configureStore({
  reducer: {[api.reducerPath]: api.reducer, sources: sources.reducer},
  middleware: get => get().concat(api.middleware, listener.middleware),
});
setupListeners(store.dispatch);
export type RootState = ReturnType<typeof store.getState>;
export const useAppSelector = useSelector.withTypes<RootState>();
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>();

const turn = (s: Source<any>): number => typeof s.every === "function" ? s.every(known(s)) : s.every;
// Keeps a source loading until the returned function is called. An answer still within its turn is not asked for again.
export function watch(s: Source<any>){
  watched.set(s.id, (watched.get(s.id) || 0) + 1);
  const sub = store.dispatch(endpoint(s.id).initiate(undefined, {forceRefetch: turn(s) / 1000, subscriptionOptions: {pollingInterval: () => turn(s), skipPollingIfUnfocused: true}}));
  return () => { watched.set(s.id, watched.get(s.id)! - 1); sub.unsubscribe(); };
}
// A hidden tab loads nothing. Shown again, it asks at once for what is past its turn.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) for (const [id, n] of watched){
    const s = all.get(id)!, at = endpoint(id).select()(store.getState()).fulfilledTimeStamp ?? 0;
    if (n && Date.now() - at >= turn(s)) refresh(s);
  }
});
// What a source last answered, or null. For a loader that builds on another source.
export const known = <T>(s: Source<T>): T | null => endpoint(s.id).select()(store.getState()).data ?? null;
// The same, asking first when nothing is known yet.
export const need = async <T>(s: Source<T>): Promise<T> => known(s) ?? await store.dispatch(endpoint(s.id).initiate(undefined, {subscribe: false})).unwrap();

// A page: its views, the first being what a phone opens, and its sources under the names its code reads them by.
// select gives them as one object, null where nothing has answered yet, with the page's own errors.
export type Defs = Record<string, Source<any>>;
export type Data<D extends Defs> = {[K in keyof D]: D[K] extends Source<infer T> ? T | null : never} & {errors: Record<string, string>};
// only: the view a source is for, when no other shows it. A phone loads it with that view.
export type Only<D> = Partial<Record<keyof D, string>>;
export interface Page<D extends Defs> { views: string[]; sources: D; only: Only<D>; select: (s: RootState) => Data<D> }
export function page<D extends Defs>(views: string[], defs: D, only: Only<D> = {}): Page<D>{
  const keys = Object.keys(defs), names = new Set(keys.map(k => defs[k].name)), picks = keys.map(k => endpoint(defs[k].id).select());
  const data = createSelector(picks.map(p => (s: RootState) => p(s).data ?? null), (...got: unknown[]) => Object.fromEntries(keys.map((k, i) => [k, got[i]])));
  const errors = createSelector((s: RootState) => s.sources.errors, e => Object.fromEntries(Object.entries(e).filter(([n]) => names.has(n))));
  return {views, sources: defs, only, select: createSelector(data, errors, (d, e) => ({...d, errors: e}) as Data<D>)};
}
// Asks a source again now, without waiting for its turn.
export const refresh = (s: Source<any>) => store.dispatch(endpoint(s.id).initiate(undefined, {subscribe: false, forceRefetch: true}));
