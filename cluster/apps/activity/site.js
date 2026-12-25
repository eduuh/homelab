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
const clock = t => new Date(t*1000).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"});

async function getJSON(url){
  const r = await fetch(url, {credentials:"same-origin", signal:AbortSignal.timeout(20000)});
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
const prom = async q => (await getJSON("/api/prom/query?query=" + encodeURIComponent(q))).data.result;
const ip = m => m.instance.split(":")[0];
const machine = n => /thinkpad/.test(n) ? "ThinkPad" : /minipc/.test(n) ? "Mini PC" : /desktop/.test(n) ? "Desktop" : n;
const big = b => b >= 1e12 ? `${(b/1e12).toFixed(2)} TB` : b >= 1e9 ? `${Math.round(b/1e9)} GB` : `${Math.round(b/1e6)} MB`;
document.addEventListener("error", e => { if (e.target.matches?.(".poster img")) e.target.remove(); }, true);
async function poll(name, load, every, after){
  if (!document.hidden){
    try { await load(); delete errors[name]; if (name === "Prometheus") $("#updated").textContent = "Updated " + new Date().toLocaleTimeString(); }
    catch (e){ errors[name] = e.message; }
    const errs = Object.entries(errors);
    $("#err").hidden = !errs.length;
    $("#err").textContent = "Could not load: " + errs.map(([n,m]) => `${n} (${m})`).join(", ");
    after();
  }
  // A hidden tab loads nothing, then catches up as soon as it is shown.
  setTimeout(poll, document.hidden ? 1000 : every, name, load, every, after);
}

$("#nav").innerHTML = [["/apps","Apps"],["/","Activity"],["/media","Media"],["/health","Health"]]
  .map(([url,name]) => `<a href="${url}" ${location.pathname === url ? 'aria-current="page"' : ""}>${name}</a>`).join("");
