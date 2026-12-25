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

const LOGIN = "Your login has expired";
async function getJSON(url){
  let r;
  // The login proxy answers an expired session with a redirect; nothing else here redirects.
  try { r = await fetch(url, {credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(20000)}); }
  catch (e){ throw new Error(!navigator.onLine ? "This device is offline" : e.name === "TimeoutError" ? "Too slow to answer" : "Could not reach the homelab"); }
  if (r.type === "opaqueredirect") throw new Error(LOGIN);
  if (r.status === 401) throw new Error("Refused this page's key");
  if ([502,503,504].includes(r.status)) throw new Error("Not answering, maybe restarting");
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
  const html = why[LOGIN] ? `${LOGIN}. <a href="">Log in again</a>` : Object.entries(why).map(([m,names]) =>
    `<div><b>${esc(names.join(", "))}</b>: ${esc(m)}. ${names.some(n => loaded[n]) ? `Showing data from ${ago(Math.min(...names.filter(n => loaded[n]).map(n => loaded[n])))}. ` : ""}Trying again by itself.</div>`).join("");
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
      if (name === "Prometheus") $("#updated").textContent = "Updated " + new Date().toLocaleTimeString();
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

$("#nav").innerHTML = [["/apps","Apps"],["/","Activity"],["/media","Media"],["/health","Health"]]
  .map(([url,name]) => `<a href="${url}" ${location.pathname === url ? 'aria-current="page"' : ""}>${name}</a>`).join("");
