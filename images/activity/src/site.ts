// Shared by every page of activity.eduuh.com: words for times and sizes, the one way to ask for data, chart pieces, tooltips and panels.
export const DAY = 86400;
export const $ = <E extends Element = HTMLElement>(s: string) => document.querySelector<E>(s);
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export const now = () => Date.now() / 1000;
export function dur(s: number){
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s/60)} min${s < 600 && s % 60 ? ` ${s % 60} s` : ""}`;
  return `${Math.floor(s/3600)} h ${Math.floor(s % 3600 / 60)} min`;
}
export const since = (t: number) => { const s = now() - t; return s < 3600 ? `${Math.max(1, Math.floor(s/60))} min` : s < 2*DAY ? `${Math.floor(s/3600)} h` : `${Math.floor(s/DAY)} days`; };
export const ago = (t: number) => now() - t < 60 ? "just now" : since(t) + " ago";
export const clock = (t: number) => new Date(t*1000).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"});

export const LOGIN = "Your login has expired";
// A source that is slow or restarting comes back by itself, so it is a notice, not an error.
const RESTARTING = "not answering, it may be restarting", SLOW = "slow to answer", UNREACHABLE = "this page cannot reach the homelab", OFFLINE = "this device is offline";
export const WAITING = [RESTARTING, SLOW, UNREACHABLE, OFFLINE];
// The answers are other programs' JSON: each loader names the parts it reads.
export async function getJSON<T = any>(url: string): Promise<T>{
  let r: Response;
  // The login proxy answers an expired session with a redirect; nothing else here redirects.
  try { r = await fetch(url, {credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(20000)}); }
  catch (e){ throw new Error(!navigator.onLine ? OFFLINE : (e as Error).name === "TimeoutError" ? SLOW : UNREACHABLE); }
  if (r.type === "opaqueredirect") throw new Error(LOGIN);
  if (r.status === 401) throw new Error("Refused this page's key");
  if ([502,503,504].includes(r.status)) throw new Error(RESTARTING);
  if (!r.ok) throw new Error(`Answered with error ${r.status}`);
  try { return await r.json(); } catch { throw new Error("Sent an answer this page cannot read"); }
}
// One row of a Prometheus instant query; a range query's rows have values instead of value.
export interface Sample { metric: Record<string, string>; value: [number, string]; values: [number, string][] }
const askProm = async (q: string): Promise<Sample[]> => (await getJSON("/api/prom/query?query=" + encodeURIComponent(q))).data.result;
// Every request is checked with the login server, so the queries a loader asks together go as one: each marks its rows
// with its number, and `or` joins them.
const NTH = "nth_query", LONGEST = 6000;   // nginx refuses an address over 8 KB
interface Ask { q: string; done: (rs: Sample[]) => void; fail: (e: unknown) => void }
let open: Ask[] | null = null;
const marked = (a: Ask, i: number) => `label_replace(${a.q}, "${NTH}", "${i}", "", "")`;
async function send(asks: Ask[]){
  try {
    if (asks.length === 1) return asks[0].done(await askProm(asks[0].q));
    const got: Sample[][] = asks.map(() => []);
    for (const r of await askProm(asks.map(marked).join(" or "))){ const {[NTH]: n, ...metric} = r.metric; got[+n].push({...r, metric}); }
    asks.forEach((a, i) => a.done(got[i]));
  } catch (e){ for (const a of asks) a.fail(e); }
}
function sendAll(asks: Ask[]){
  let part: Ask[] = [], size = 0;
  for (const a of asks){
    const more = encodeURIComponent(marked(a, 99) + " or ").length;
    if (part.length && size + more > LONGEST){ send(part); part = []; size = 0; }
    part.push(a); size += more;
  }
  send(part);
}
export const prom = (q: string) => new Promise<Sample[]>((done, fail) => {
  if (!open){ const asks: Ask[] = open = []; queueMicrotask(() => { if (open === asks) open = null; sendAll(asks); }); }
  open.push({q, done, fail});
});
// Called before each source loads, so that one source's slow or failing query does not hold up another's.
export const apart = () => { open = null; };
// Keeps an answer for ms: for history that is slow to read and hardly changes.
export function keep<T>(ms: number, load: () => Promise<T>): () => Promise<T>{
  let got: Promise<T> | null = null, at = 0;
  return () => {
    if (!got || Date.now() - at >= ms){ const mine = got = load(); at = Date.now(); mine.catch(() => { if (got === mine) got = null; }); }
    return got;
  };
}
export const ip = (m: Record<string, string>) => m.instance.split(":")[0];
export const machine = (n: string) => /thinkpad|w-portable/.test(n) ? "ThinkPad" : /minipc/.test(n) ? "Mini PC" : /desktop/.test(n) ? "Desktop" : n;
export const big = (b: number) => b >= 1e12 ? `${(b/1e12).toFixed(2)} TB` : b >= 1e9 ? `${Math.round(b/1e9)} GB` : `${Math.round(b/1e6)} MB`;
export const FULL = 90;   // percent of memory or disk

// Round hours, leaving out those too close to either end for their label.
export function dayAxis(t0: number, len = DAY){
  const step = 3600 * ([.25,.5,1,2,3].find(h => len / 3600 / h <= 4) || 6), out = [];
  for (let t = new Date(t0*1000).setHours(0,0,0,0) / 1000; t < t0 + len; t += step){
    const x = (t - t0) / len * 100;
    if (x > 6 && x < 86) out.push(`<span style="left:${x.toFixed(2)}%">${clock(t).replace(/:00(?=\s?[ap])/i, "")}</span>`);
  }
  return out.join("") + '<span style="left:100%">Now</span>';
}
export const niceMax = (v: number) => { const e = 10 ** Math.floor(Math.log10(v)); return [1,1.5,2,3,4,5,6,8,10].find(m => m*e >= v)! * e; };
export type Point = [number, number];
// A line over a soft fill. A gap longer than two samples (something was down) breaks both.
export function area(pts: Point[], X: (t: number) => number, Y: (v: number) => number, color: string, soft = .2){
  const runs: string[][][] = []; let prev = 0;
  for (const [t,v] of pts){ if (t - prev > 600) runs.push([]); runs.at(-1)!.push([X(t).toFixed(1), Y(v).toFixed(1)]); prev = t; }
  const line = runs.map(r => "M" + r.join("L")).join(""), fill = runs.map(r => `M${r[0][0]},${Y(0)}L${r.join("L")}L${r.at(-1)![0]},${Y(0)}Z`).join("");
  return `<path d="${fill}" fill="${color}" opacity="${soft}"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`;
}
export const mbps = (b: number) => b >= 1e6 ? `${(b/1e6).toFixed(b >= 1e7 ? 0 : 1)} Mbps` : b >= 1e4 ? `${(b/1e6).toFixed(2)} Mbps` : "0 Mbps";

// ---------- tooltips ----------
document.body.insertAdjacentHTML("beforeend", '<div id="tip"></div>');
const tip = $("#tip")!;
export function showTip(html: string, x: number, y: number){
  const over = $("dialog[open]") || document.body;   // an open dialog covers everything outside it
  if (tip.parentNode !== over) over.append(tip);
  tip.innerHTML = html; tip.style.display = "block";
  tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x + 14)) + "px";
  tip.style.top = Math.max(8, Math.min(innerHeight - tip.offsetHeight - 8, y + 16)) + "px";
}
export const hideTip = () => { tip.style.display = "none"; $("#cross")?.setAttribute("visibility", "hidden"); };
const tipped = (e: Event) => (e.target as Element).closest?.<HTMLElement>("[data-tip]");
// Anything with data-tip shows it on hover and on keyboard focus.
for (const ev of ["pointerover", "focusin"]) document.addEventListener(ev, e => {
  const el = tipped(e); if (!el) return;
  const b = el.getBoundingClientRect(), at = e as PointerEvent; showTip(esc(el.dataset.tip), at.clientX ?? b.left, at.clientY ?? b.bottom);
});
for (const ev of ["pointerout", "focusout"]) document.addEventListener(ev, e => { if (tipped(e)) hideTip(); });

// ---------- panels ----------
// A panel is an address with a # in it. Opened by a tap, that is a step in the history, which closing takes back; an
// address opened as it is has no step before it.
let stepped = false;
addEventListener("hashchange", () => { stepped = !!location.hash; });
export function dropHash(){
  if (location.hash){ if (stepped) history.back(); else history.replaceState(history.state, "", location.pathname + location.search); }
  stepped = false;
}
export function sheet(box: HTMLDialogElement){
  box.addEventListener("click", e => { if (e.target === box || (e.target as Element).closest("[data-shut]")) box.close(); });
  // On a phone a panel is a sheet, which a finger can pull down and away.
  let pull: {x: number; y: number; d: number} | null = null;
  box.addEventListener("touchstart", e => { const t = e.touches[0]; pull = innerWidth <= 860 && box.scrollTop <= 0 && e.touches.length === 1 ? {x:t.clientX, y:t.clientY, d:0} : null; }, {passive:true});
  box.addEventListener("touchmove", e => {
    if (!pull) return;
    const dx = Math.abs(e.touches[0].clientX - pull.x), dy = e.touches[0].clientY - pull.y;
    if (!pull.d && (dy < 0 || dx > dy)){ if (dx + Math.abs(dy) > 8) pull = null; return; }
    pull.d = Math.max(0, dy); box.style.translate = `0 ${pull.d}px`;
  }, {passive:true});
  for (const ev of ["touchend", "touchcancel"]) box.addEventListener(ev, () => { box.style.translate = ""; if (ev === "touchend" && pull && pull.d > 90) box.close(); pull = null; });
}
