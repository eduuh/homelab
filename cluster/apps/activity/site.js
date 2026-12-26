// Shared by every page of activity.eduuh.com.
"use strict";
const DAY = 86400, errors = {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const now = () => Date.now() / 1000;
function dur(s){
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s/60)} min${s < 600 && s % 60 ? ` ${s % 60} s` : ""}`;
  return `${Math.floor(s/3600)} h ${Math.floor(s % 3600 / 60)} min`;
}
const since = t => { const s = now() - t; return s < 3600 ? `${Math.max(1, Math.floor(s/60))} min` : s < 2*DAY ? `${Math.floor(s/3600)} h` : `${Math.floor(s/DAY)} days`; };
const ago = t => now() - t < 60 ? "just now" : since(t) + " ago";
const clock = t => new Date(t*1000).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"});

const LOGIN = "Your login has expired";
// A source that is slow or restarting comes back by itself, so it is a notice, not an error.
const RESTARTING = "not answering, it may be restarting", SLOW = "slow to answer", UNREACHABLE = "this page cannot reach the homelab", OFFLINE = "this device is offline";
const WAITING = [RESTARTING, SLOW, UNREACHABLE, OFFLINE];
async function getJSON(url){
  let r;
  // The login proxy answers an expired session with a redirect; nothing else here redirects.
  try { r = await fetch(url, {credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(20000)}); }
  catch (e){ throw new Error(!navigator.onLine ? OFFLINE : e.name === "TimeoutError" ? SLOW : UNREACHABLE); }
  if (r.type === "opaqueredirect") throw new Error(LOGIN);
  if (r.status === 401) throw new Error("Refused this page's key");
  if ([502,503,504].includes(r.status)) throw new Error(RESTARTING);
  if (!r.ok) throw new Error(`Answered with error ${r.status}`);
  try { return await r.json(); } catch { throw new Error("Sent an answer this page cannot read"); }
}
const prom = async q => (await getJSON("/api/prom/query?query=" + encodeURIComponent(q))).data.result;
const ip = m => m.instance.split(":")[0];
const machine = n => /thinkpad/.test(n) ? "ThinkPad" : /minipc/.test(n) ? "Mini PC" : /desktop/.test(n) ? "Desktop" : n;
const big = b => b >= 1e12 ? `${(b/1e12).toFixed(2)} TB` : b >= 1e9 ? `${Math.round(b/1e9)} GB` : `${Math.round(b/1e6)} MB`;
document.addEventListener("error", e => { if (e.target.matches?.(".poster img")) e.target.remove(); }, true);
const GRACE = 45, loaded = {}, failing = {};   // a pod restart takes about 30 s and is not worth a warning
function showErrors(){
  const why = {};
  for (const [n,m] of Object.entries(errors)) (why[m] ||= []).push(n);
  const html = why[LOGIN] ? `<div>${LOGIN}. <a href="">Log in again</a></div>` : Object.entries(why).map(([m,names]) => {
    const old = names.some(n => loaded[n]) ? ` Showing data from ${ago(Math.min(...names.filter(n => loaded[n]).map(n => loaded[n])))}.` : "";
    return WAITING.includes(m) ? `<div class="soft"><i></i><span>Waiting for <b>${esc(names.join(", "))}</b>: ${esc(m)}.${old}</span></div>`
      : `<div><b>${esc(names.join(", "))}</b>: ${esc(m)}.${old} Trying again by itself.</div>`; }).join("");
  $("#err").hidden = !html;
  if ($("#err").dataset.html !== html){ $("#err").dataset.html = html; $("#err").innerHTML = html; }
  // Cards that depend on a failing source are dimmed, or say so when they never had data.
  for (const el of document.querySelectorAll("[data-from]")){
    const bad = el.dataset.from.split(",").filter(n => errors[n]);
    el.classList.toggle("stale", bad.some(n => loaded[n]));
    const wait = el.querySelector(".empty.wait"); if (wait) wait.textContent = bad.length ? `No data: ${bad.join(", ")} did not answer` : "Waiting for data";
  }
}
async function poll(name, load, every, after){
  let next = every;
  if (!document.hidden){
    try {
      await load(); loaded[name] = now(); delete errors[name]; delete failing[name];
      if (name === "Prometheus" && !$("#page")) $("#updated").textContent = "Updated " + clock(now());   // Activity draws its own
    } catch (e){
      const f = failing[name] ||= {since:now(), tries:0};
      next = Math.min(every, 5000 * 2 ** f.tries++, 60000);
      if (!loaded[name] || now() - f.since > GRACE || e.message === LOGIN) errors[name] = e.message;
    }
    after(); showErrors();
  }
  // A hidden tab loads nothing, then catches up as soon as it is shown.
  setTimeout(poll, document.hidden ? 1000 : next, name, load, every, after);
}

// Tabs along the top, or along the bottom of a phone, where they get an icon (Lucide).
$("#nav").innerHTML = [
  ["/apps","Apps",'<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>'],
  ["/","Activity",'<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>'],
  ["/media","Media",'<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>'],
  ["/firewall","Firewall",'<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>'],
  ["/health","Health",'<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>']
].map(([url,name,pic]) => `<a href="${url}" ${location.pathname === url ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${pic}</svg>${name}</a>`).join("");
const FULL = 90;   // percent of memory or disk
// Round hours, leaving out those too close to either end for their label.
function dayAxis(t0, len = DAY){
  const step = 3600 * ([.25,.5,1,2,3].find(h => len / 3600 / h <= 4) || 6), out = [];
  for (let t = new Date(t0*1000).setHours(0,0,0,0) / 1000; t < t0 + len; t += step){
    const x = (t - t0) / len * 100;
    if (x > 6 && x < 86) out.push(`<span style="left:${x.toFixed(2)}%">${clock(t).replace(/:00(?=\s?[ap])/i, "")}</span>`);
  }
  return out.join("") + '<span style="left:100%">Now</span>';
}
const niceMax = v => { const e = 10 ** Math.floor(Math.log10(v)); return [1,2,5,10].find(m => m*e >= v) * e; };
// A line over a soft fill. A gap longer than two samples (something was down) breaks both.
function area(pts, X, Y, color, soft = .2){
  const runs = []; let prev = 0;
  for (const [t,v] of pts){ if (t - prev > 600) runs.push([]); runs.at(-1).push([X(t).toFixed(1), Y(v).toFixed(1)]); prev = t; }
  const line = runs.map(r => "M" + r.join("L")).join(""), fill = runs.map(r => `M${r[0][0]},${Y(0)}L${r.join("L")}L${r.at(-1)[0]},${Y(0)}Z`).join("");
  return `<path d="${fill}" fill="${color}" opacity="${soft}"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`;
}
const mbps = b => b >= 1e6 ? `${(b/1e6).toFixed(b >= 1e7 ? 0 : 1)} Mbps` : b >= 1e4 ? `${(b/1e6).toFixed(2)} Mbps` : "0 Mbps";

// ---------- tooltips ----------
document.body.insertAdjacentHTML("beforeend", '<div id="tip"></div>');
const tip = $("#tip");
function showTip(html, x, y){
  const over = $("dialog[open]") || document.body;   // an open dialog covers everything outside it
  if (tip.parentNode !== over) over.append(tip);
  tip.innerHTML = html; tip.style.display = "block";
  tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x + 14)) + "px";
  tip.style.top = Math.max(8, Math.min(innerHeight - tip.offsetHeight - 8, y + 16)) + "px";
}
const hideTip = () => { tip.style.display = "none"; $("#cross")?.setAttribute("visibility", "hidden"); };
// Anything with data-tip shows it on hover and on keyboard focus.
for (const ev of ["pointerover", "focusin"]) document.addEventListener(ev, e => {
  const el = e.target.closest?.("[data-tip]"); if (!el) return;
  const b = el.getBoundingClientRect(); showTip(esc(el.dataset.tip), e.clientX ?? b.left, e.clientY ?? b.bottom);
});
for (const ev of ["pointerout", "focusout"]) document.addEventListener(ev, e => { if (e.target.closest?.("[data-tip]")) hideTip(); });

// ---------- traffic charts ----------
function drawFlows(sel, axis, flows){
  const svg = $(sel), W = svg.clientWidth, H = 180, t1 = now(), t0 = t1 - DAY;
  const max = niceMax(Math.max(1e6, ...flows.flatMap(f => f.pts.map(p => p[1])))), X = t => (t - t0) / DAY * W, Y = v => H - 4 - v / max * (H - 10);
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.dataset.t0 = t0;
  const ys = [0, max/2, max];
  svg.innerHTML = ys.map(v => `<line class="g" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`).join("") + flows.map(f => {
    return area(f.pts.filter(p => p[0] >= t0), X, Y, f.color);
  }).join("") + ys.slice(1).map(v => `<text x="2" y="${Y(v) + (v === max ? 15 : -5)}">${mbps(v)}</text>`).join("") + `<line class="cross" y1="0" y2="${H}" stroke="#9aa0a9" visibility="hidden"/>`;
  $(axis).innerHTML = dayAxis(t0);
}
const flowKeys = flows => flows.map(f => `<span><i class="key" style="background:${f.color}"></i>${f.name}<b class="num">${mbps(f.pts.at(-1)?.[1] || 0)}</b></span>`).join("");
// The time under the pointer, and each line's value then.
function flowTips(sel, ready, flows){
  const svg = $(sel), cross = () => svg.querySelector(".cross");
  svg.addEventListener("pointermove", e => {
    if (!ready()) return;
    const box = svg.getBoundingClientRect(), t0 = +svg.dataset.t0, c = cross();
    const t = Math.round((t0 + (e.clientX - box.left) / box.width * DAY) / 300) * 300, px = (t - t0) / DAY * box.width;
    c.setAttribute("x1", px); c.setAttribute("x2", px); c.setAttribute("visibility", "visible");
    showTip(`<span class="sub">${clock(t)}</span>` + flows().map(f => { const v = f.pts.find(p => p[0] === t)?.[1];
      return `<div><span class="key" style="background:${f.color}"></span><b class="num">${v == null ? "no data" : mbps(v)}</b> <span class="sub">${f.name}</span></div>`; }).join(""), e.clientX, e.clientY);
  });
  svg.addEventListener("pointerleave", () => { hideTip(); cross()?.setAttribute("visibility", "hidden"); });
}

// ---------- panels ----------
function sheet(box){
  box.addEventListener("click", e => { if (e.target === box || e.target.closest("[data-shut]")) box.close(); });
  // On a phone a panel is a sheet, which a finger can pull down and away.
  let pull = null;
  box.addEventListener("touchstart", e => { const t = e.touches[0]; pull = innerWidth <= 860 && box.scrollTop <= 0 && e.touches.length === 1 ? {x:t.clientX, y:t.clientY, d:0} : null; }, {passive:true});
  box.addEventListener("touchmove", e => {
    if (!pull) return;
    const dx = Math.abs(e.touches[0].clientX - pull.x), dy = e.touches[0].clientY - pull.y;
    if (!pull.d && (dy < 0 || dx > dy)) return void (dx + Math.abs(dy) > 8 && (pull = null));
    pull.d = Math.max(0, dy); box.style.translate = `0 ${pull.d}px`;
  }, {passive:true});
  for (const ev of ["touchend", "touchcancel"]) box.addEventListener(ev, () => { box.style.translate = ""; if (ev === "touchend" && pull?.d > 90) box.close(); pull = null; });
}
