// The Apps page: a launcher, and how each app is doing.
import {html, render, useEffect, useRef, useState} from "./preact.js";
import {begin, getState, setState, showView, source, useAll, useStore, useWide, waiting} from "./store.js";
import {Card, Chips, Dots, Empty, Gauge, Icon, LineChart, More, Raw, Sheet, Stats, Tabs} from "./ui.js";
import {Alerts, Hills} from "./hero.js";
import {alertTitle} from "./sources.js";

// ---------- loading ----------
async function loadApps(){
  return getState().apps || (await getJSON("/apps.json")).map(({labels:l, targets}) => ({name:l.app, group:l.__group, url:l.__link, icon:l.__icon, top:+l.__top || 0,
    about:l.__about, check:targets[0], pods:l.__pods, container:l.__container, on:l.__on ? [l.__on] : null}));
}
async function loadChecks(){
  const end = Math.floor(now()/300)*300;
  const [ok, time, down, day] = await Promise.all([
    prom("min by (app)(probe_success)"), prom("max by (app)(probe_duration_seconds)"),
    prom("(time() - max by (app)(max_over_time(timestamp(probe_success == 1)[24h:1m]))) and on (app) (probe_success == 0)"),
    getJSON(`/api/prom/query_range?query=${encodeURIComponent("avg by (app)(avg_over_time(probe_success[1h]))")}&start=${end - 23*3600}&end=${end}&step=3600`)
  ]);
  if (!ok.length) throw new Error("no results yet");
  const of = rs => Object.fromEntries(rs.map(r => [r.metric.app, +r.value[1]]));
  return {ok:of(ok), time:of(time), down:of(down), end,
    day:Object.fromEntries(day.data.result.map(r => [r.metric.app, Object.fromEntries(r.values.map(([t,v]) => [t,+v]))]))};
}
// An app counts for every machine that runs one of its parts, such as its database:
// those are the apps that suffer when the machine goes down.
async function loadPlaces(){
  const apps = await loadApps(), pods = (await prom('max by (namespace, pod, node)(kube_pod_info{node!=""} and on (namespace, pod) kube_pod_status_phase{phase=~"Running|Pending"} == 1)')).map(r => r.metric);
  if (!pods.length) throw new Error("no pods listed");
  return Object.fromEntries(apps.map(a => { const at = selector(a), re = at && new RegExp(`^(${at.pods})$`);
    return [a.name, a.on || (at ? [...new Set(pods.filter(p => p.namespace === at.ns && re.test(p.pod)).map(p => machine(p.node)))].sort() : [])]; }));
}
const mem = b => b >= 1e9 ? `${(b/1e9).toFixed(1)} GB` : `${Math.round(b/1e6)} MB`;
const pct = v => v == null ? "–" : v === 1 ? "100%" : `${(Math.floor(v * 10000) / 100).toFixed(2)}%`;   // never rounds an outage up to 100
const ms = s => s >= 1 ? `${s.toFixed(1)} s` : `${Math.max(1, Math.round(s * 1000))} ms`;
// Where an app runs comes from its check address: http://<service>.<namespace>.svc...
// Pods are named after the service unless apps.json says otherwise with __pods.
function selector(a){
  const m = a.check.match(/^https?:\/\/([\w-]+)\.([\w-]+)\.svc\./);
  return m && {ns:m[2], pods:a.pods || `${m[1]}-([a-z0-9]+-[a-z0-9]{5}|[0-9]+)`};
}
async function details(a){
  const app = `{app=${JSON.stringify(a.name)}}`, at = selector(a), end = Math.floor(now()/300)*300, num = rs => rs[0] ? +rs[0].value[1] : null;
  const range = async q => ((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end-DAY}&end=${end}&step=300`)).data.result[0]?.values || []).map(([t,v]) => [t,+v]);
  const [day, week, month, first, time] = await Promise.all([
    prom(`avg(avg_over_time(probe_success${app}[24h]))`), prom(`avg(avg_over_time(probe_success${app}[7d]))`), prom(`avg(avg_over_time(probe_success${app}[30d]))`),
    prom(`min(min_over_time(timestamp(probe_success${app})[30d:10m]))`), range(`max(max_over_time(probe_duration_seconds${app}[5m]))`)]);
  const d = {day:num(day), week:num(week), month:num(month), first:num(first), time, end};
  if (!at) return d;
  const pod = `namespace="${at.ns}",pod=~"${at.pods.replace(/\\/g, "\\\\")}"`, c = `${pod},container${a.container ? `="${a.container}"` : '!=""'}`;
  const [info, where, start, ready, cpu, ram, limit, restarts, claims, used, cap, got, sent, cpuDay, backup, alerts] = await Promise.all([
    // Finished and evicted pods stay listed for a while; they are not part of the app any more.
    prom(`max by (pod, container, image_spec, image)(kube_pod_container_info{${c}} and on (namespace, pod) kube_pod_status_phase{${pod},phase=~"Running|Pending"} == 1)`), prom(`max by (pod, node)(kube_pod_info{${pod}})`), prom(`max by (pod)(kube_pod_start_time{${pod}})`),
    prom(`max by (pod, container)(kube_pod_container_status_ready{${c}})`),
    prom(`sum by (pod, container)(rate(container_cpu_usage_seconds_total{${c}}[5m]))`), prom(`sum by (pod, container)(container_memory_working_set_bytes{${c}})`),
    prom(`max by (pod, container)(kube_pod_container_resource_limits{${c},resource="memory"})`), prom(`sum by (pod, container)(increase(kube_pod_container_status_restarts_total{${c}}[7d]))`),
    prom(`max by (persistentvolumeclaim)(kube_pod_spec_volumes_persistentvolumeclaims_info{${pod}})`),
    prom(`max by (persistentvolumeclaim)(kubelet_volume_stats_used_bytes{namespace="${at.ns}"})`), prom(`max by (persistentvolumeclaim)(kubelet_volume_stats_capacity_bytes{namespace="${at.ns}"})`),
    prom(`sum(increase(container_network_receive_bytes_total{${pod},interface="eth0"}[24h]))`), prom(`sum(increase(container_network_transmit_bytes_total{${pod},interface="eth0"}[24h]))`),
    range(`sum(rate(container_cpu_usage_seconds_total{${c}}[5m]))`), prom(`max(kube_cronjob_status_last_successful_time{namespace="${at.ns}",cronjob="postgres-backup"})`), getJSON("/api/alerts")]);
  const of = (rs, k) => { const r = rs.find(r => Object.entries(k).every(([n,v]) => r.metric[n] === v)); return r ? +r.value[1] : null; };
  const parts = {};
  for (const {metric:m} of info){
    const base = m.pod.replace(/-[0-9a-f]{32}$|-[a-z0-9]+-[a-z0-9]{5}$|-[0-9]+$/, ""), k = {pod:m.pod, container:m.container}, image = m.image_spec || m.image;
    const p = parts[`${base}/${m.container}/${image}`] ||= {base, container:m.container, version:(image.match(/:([^:@/]+)(@|$)/)?.[1] || "Fixed build").replace(/^([0-9a-f]{12})[0-9a-f]{28,}$/, "$1"), copies:0, ready:0, cpu:0, ram:0, limit:null, restarts:0, on:new Set(), since:Infinity};
    p.copies++; p.ready += of(ready, k) || 0; p.cpu += of(cpu, k) || 0; p.ram += of(ram, k) || 0; p.restarts += Math.round(of(restarts, k) || 0);
    const l = of(limit, k); if (l) p.limit = (p.limit || 0) + l;
    p.on.add(machine(where.find(r => r.metric.pod === m.pod)?.metric.node || "?")); p.since = Math.min(p.since, of(start, {pod:m.pod}) ?? Infinity);
  }
  const all = Object.values(parts), re = new RegExp(`^(${at.pods})$`), names = claims.map(r => r.metric.persistentvolumeclaim);
  return {...d, at, cpuDay, parts:all.sort((x,y) => y.ram - x.ram), cpu:all.reduce((s,p) => s + p.cpu, 0), ram:all.reduce((s,p) => s + p.ram, 0),
    disks:names.map(n => ({name:n, used:of(used, {persistentvolumeclaim:n}), cap:of(cap, {persistentvolumeclaim:n})})).filter(v => v.cap).sort((x,y) => y.used - x.used),
    got:a.container ? null : num(got), sent:a.container ? null : num(sent), backup:all.some(p => /postgres/.test(p.base)) ? num(backup) : null,
    alerts:alerts.filter(x => x.labels.namespace === at.ns && (re.test(x.labels.pod || "") || names.includes(x.labels.persistentvolumeclaim)))};
}

// ---------- one app ----------
const CDN = "https://cdn.jsdelivr.net/";
// Logos come from the internet; an app shows its first letter without it, or while one is slow to come.
function Logo({a}){
  const [got, setGot] = useState(""), [set, name] = a.icon.split(":");
  const src = set === "mdi" ? `npm/@mdi/svg@7.4.47/svg/${name}.svg` : `gh/homarr-labs/dashboard-icons/${name.endsWith(".png") ? `png/${name}` : `svg/${name}.svg`}`;
  return html`<span class="logo ${set === "mdi" ? "line" : /karakeep/.test(name) ? "dark" : ""}">${got !== "yes" && html`<i class=${got ? "" : "late"} aria-hidden="true">${a.name[0]}</i>`}${got !== "no" && html`<img alt="" src="${CDN}${src}" onLoad=${() => setGot("yes")} onError=${() => setGot("no")}/>`}</span>`;
}
// Old results would show an app as up long after anyone last looked.
const FIRST = {loading:true, ok:{}, time:{}, down:{}, day:{}}, checksOf = s => s.errors.Prometheus ? null : s.checks || FIRST;
function state(a, c){
  const ok = c?.ok[a.name];
  return ok == null ? {text:c?.loading ? "Checking…" : "Not checked"} : ok ? {up:true, text:"Up", time:ms(c.time[a.name])} : {down:true, text:c.down[a.name] == null ? "Down" : `Down for ${since(now() - c.down[a.name])}`};
}
const dayText = d => { const v = Object.values(d || {}); return v.length ? `Up ${pct(v.reduce((x, y) => x + y, 0) / v.length)} of the last day` : "Not checked in the last day"; };
// One block an hour, or for every two where there is no room to tell 24 apart; the worse hour counts.
const Hours = ({a, c, each = 1}) => c && html`<span class="hours" role="img" aria-label=${dayText(c.day[a.name])}>${Array.from({length:24 / each}, (_, i) => {
  const got = Array.from({length:each}, (_, k) => c.day[a.name]?.[c.end - (23 - i*each - k)*3600]).filter(v => v != null), last = i === 24 / each - 1, v = last && c.ok[a.name] === 0 ? 0 : got.length ? Math.min(...got) : null; return html`<i class=${v == null ? "" : v > .99 ? "up" : v > 0 ? "some" : "out"}/>`; })}</span>`;
const Out = ({a, ...rest}) => html`<a href=${a.url} target="_blank" rel="noreferrer" ...${rest}/>`;
const more = a => () => { location.hash = encodeURIComponent(a.name); };
// On a phone's launcher a tap opens the app. The status list, and the button on a wide screen's tile, open its details.
const Launch = ({a, st, pick}) => html`<${Out} a=${a} class="launch ${st.down ? "down" : ""} ${pick ? "pick" : ""}"><${Logo} a=${a}/><span class="n">${a.name}</span>${st.down && html`<span class="off-tag">Down</span>`}<//>`;
const Status = ({a, st, c, on, pick}) => html`<button type="button" class="item opens app ${st.down ? "down" : ""} ${pick ? "pick" : ""}" onClick=${more(a)}><${Logo} a=${a}/>
  <span class="txt"><span class="n">${a.name}</span><span class="sub ${st.down ? "bad" : ""}"><${Dots} parts=${[st.text, st.time, on[0] && on[0] + (on.length > 1 ? ` +${on.length - 1}` : "")]}/></span></span><${Hours} a=${a} c=${c} each=${2}/><${Icon} name="next" class="ic go"/></button>`;
const Tile = ({a, st, c, on, pick}) => html`<div class="tile ${st.down ? "down" : ""} ${pick ? "pick" : ""}"><${Logo} a=${a}/>
  <div class="txt"><${Out} a=${a} class="n">${a.name}<//><span class="about">${a.about}</span><span class="sub ${st.down ? "bad" : ""}" title=${on.join(", ")}><${Dots} parts=${[st.text, st.time, on.join(", ")]}/></span><${Hours} a=${a} c=${c}/></div>
  <button type="button" class="info" aria-label="Details for ${a.name}" title="Details" onClick=${more(a)}><${Icon} name="info"/></button></div>`;

// ---------- details ----------
const Part = ({p, twin}) => html`<div class="part"><div class="row"><b class="n">${p.base}${twin && ` · ${p.container}`}</b><span class="num sub">${p.version}</span></div>
  <div class="sub"><${Dots} parts=${[p.copies > 1 && `${p.copies} copies`, `${p.cpu.toFixed(2)} cores`, p.limit ? `${mem(p.ram)} of ${mem(p.limit)}` : mem(p.ram), [...p.on].join(", "), p.since !== Infinity && `running for ${since(p.since)}`]}/></div>
  ${p.ready < p.copies && html`<div class="bad">${p.copies > 1 ? `${p.copies - p.ready} not ready` : "Not ready"}</div>`}${p.limit && p.ram / p.limit > .9 && html`<div class="bad">Close to its memory limit</div>`}${p.restarts > 0 && html`<div class="wait">Restarted ${p.restarts} ${p.restarts === 1 ? "time" : "times"} in 7 days</div>`}</div>`;
const Chart = ({id, title, pts, end, text, tick = text}) => html`<${LineChart} id=${id} peak title=${title} from=${end - DAY} max=${niceMax(Math.max(...pts.map(p => p[1]), 0) || 1)} text=${text} tick=${tick} label="${title} over the last 24 hours" lines=${[{name:title, color:"#338ced", pts, now:pts.at(-1)?.[1]}]}/>`;
function Details({a, s}){
  const [got, set] = useState({}), c = checksOf(s), st = state(a, c), d = got.name === a.name ? got.d : a.last;
  useEffect(() => {
    let timer, gone = false;
    // A failed refresh keeps the last figures, and says how old they are.
    const refresh = async () => { let failed; try { a.last = {...await details(a), read:now()}; } catch (e){ failed = e.message; } if (!gone){ set({name:a.name, d:a.last, failed}); timer = setTimeout(refresh, 30000); } };
    refresh(); return () => { gone = true; clearTimeout(timer); };
  }, [a.name]);
  const on = s.places?.[a.name] || a.on || [], facts = [];
  // Until the checks have run that long, a figure covers less than its label would say.
  const up = (days, name) => d.first && now() - d.first >= days*DAY ? `Up, ${name}` : "Up since first check";
  if (d){
    if (d.at && d.first && now() - d.first >= 30*DAY) facts.push(["Up, 30 days", pct(d.month)]);
    if (d.got != null) facts.push(["Traffic, 24 hours", `${big(d.got)} in, ${big(d.sent || 0)} out`]);
    if (d.backup) facts.push(["Database backup", ago(d.backup)]);
    facts.push(["Runs", d.at ? `In the cluster, namespace ${d.at.ns}` : `Outside the cluster, on ${on[0]}, at ${new URL(a.check).hostname}. Only its checks are measured here.`]);
    if (d.first && now() - d.first < 30*DAY) facts.push(["Checks began", ago(d.first)]);
  }
  return html`<div class="head"><${Logo} a=${a}/><div class="who"><h2>${a.name}</h2><div class="sub">${st.down ? html`<span class="bad">${st.text}</span>` : st.up ? html`<span class="good">Up</span> · answers in ${st.time}` : st.text}</div></div>
      <button class="btn shut" type="button" data-shut aria-label="Close"><${Icon} name="shut"/></button></div>
    <p class="about">${a.about}</p><${Out} a=${a} class="btn go wide">Open ${a.name}<${Icon} name="out"/><//>
    ${!d ? html`<${Empty}>${got.failed ? `Could not load the details (${got.failed})` : "Loading details…"}<//>` : html`
      ${got.failed && html`<p class="wait">Could not refresh, so these are the figures from ${ago(d.read)}.</p>`}
      ${(d.alerts || []).map(x => html`<p class=${x.labels.severity === "critical" ? "bad" : "wait"}><b>${alertTitle(x)}</b></p>`)}
      <${Stats} items=${[[pct(d.day), up(1, "24 hours")], ...(d.first && now() - d.first >= 7*DAY ? [[pct(d.week), up(7, "7 days")]] : []), ...(d.at ? [[d.parts.length ? d.cpu.toFixed(2) : "–", "CPU cores"], [d.parts.length ? mem(d.ram) : "–", "Memory"]] : d.first && now() - d.first >= 30*DAY ? [[pct(d.month), up(30, "30 days")]] : [])]}/>
      <div class="pair"><${Chart} id="time-c" title="Time to answer" pts=${d.time} end=${d.end} text=${ms}/>${d.at && html`<${Chart} id="cpu-c" title="CPU cores" pts=${d.cpuDay} end=${d.end} text=${v => v.toFixed(2)} tick=${v => +v.toFixed(3)}/>`}</div>
      ${d.at && html`<h3>What it runs</h3>${d.parts.length ? html`<div class="parts">${d.parts.map(p => html`<${Part} p=${p} twin=${d.parts.some(o => o !== p && o.base === p.base)}/>`)}</div>` : html`<p class="bad">Nothing is running for this app right now</p>`}`}
      ${d.disks?.length > 0 && html`<h3>Storage</h3><div class="gauges">${d.disks.map(v => html`<${Gauge} key=${v.name} name=${v.name} value="${big(v.used)} of ${big(v.cap)}" pct=${100 * v.used / v.cap} bad=${v.used / v.cap > .9}/>`)}</div>`}
      <h3>More</h3><dl class="specs">${facts.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`}`;
}

// ---------- the top: time, weather, search ----------
const CLOUD = '<path d="M7 18a4 4 0 0 1-.5-7.970A6 6 0 0 1 18 9.500 4.300 4.300 0 0 1 17.500 18Z"/>', HIGH = '<path d="M7 14a4 4 0 0 1-.5-7.970A6 6 0 0 1 18 5.500 4.300 4.300 0 0 1 17.500 14Z"/>';
const SKY = [   // WMO weather codes, up to and including the first number
  [1, "Clear", '<circle cx="12" cy="12" r="4.500"/><path d="M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M18.700 5.300l-1.400 1.400M6.700 17.300l-1.400 1.400"/>', '<path d="M20 14.500A8.500 8.500 0 1 1 9.500 4a7 7 0 0 0 10.500 10.500Z"/>'],
  [2, "Partly cloudy", CLOUD], [3, "Cloudy", CLOUD], [48, "Fog", HIGH + '<path d="M5 18h14M8 21h8"/>'],
  [67, "Rain", HIGH + '<path d="M8 17.500l-1 3M12.500 17.500l-1 3M17 17.500l-1 3"/>'], [77, "Snow", HIGH + '<path d="M8 19h.01M12 21h.01M16 19h.01"/>'],
  [82, "Showers", HIGH + '<path d="M8 17.500l-1 3M12.500 17.500l-1 3M17 17.500l-1 3"/>'], [86, "Snow showers", HIGH + '<path d="M8 19h.01M12 21h.01M16 19h.01"/>'],
  [99, "Thunderstorm", HIGH + '<path d="m13 14-3 4h4l-2 4"/>']];
const loadWeather = () => getJSON("/api/weather");
const useNow = () => { const [d, set] = useState(() => new Date()); useEffect(() => { const t = setInterval(() => set(new Date()), 1000); return () => clearInterval(t); }, []); return d; };
function Weather({w}){
  if (!w?.current) return null;
  const [, name, sun, moon] = SKY.find(s => w.current.weather_code <= s[0]);
  return html`<div class="weather"><${Raw} as="svg" viewBox="0 0 24 24" aria-hidden="true" code=${!w.current.is_day && moon || sun}/><div><b>${Math.round(w.current.temperature_2m)}°C</b><span>${name}${useWide() ? " in Nairobi" : ""} · ${Math.round(w.daily.temperature_2m_min[0])}° to ${Math.round(w.daily.temperature_2m_max[0])}°</span></div></div>`;
}
function Clock({w}){
  const d = useNow();
  return html`<header><div><h1>${d.toLocaleTimeString("en-GB", {hour:"2-digit", minute:"2-digit"})}</h1><span class="date">${d.toLocaleDateString("en-GB", {weekday:"long", day:"numeric", month:"long"})}</span></div><${Weather} w=${w}/></header>`;
}
// What is wrong, worst first, as the hero of every page lists it.
function trouble(s){
  const c = checksOf(s), down = (s.apps || []).filter(a => c?.ok[a.name] === 0), crit = (s.alerts || []).filter(a => a.labels.severity === "critical").length, n = s.alerts?.length;
  return [...(down.length ? [[down.length <= 2 ? `${down.map(a => a.name).join(" and ")} ${down.length === 1 ? "is" : "are"} down` : `${down.length} apps are down`, "status"]] : []),
    ...(n ? [[(s.errors.Alertmanager ? "Earlier: " : "") + (n === 1 ? alertTitle(s.alerts[0]) : `${n}${crit === n ? " critical" : ""} alerts${crit && crit < n ? `, ${crit} critical` : ""}`), "/health", crit ? "" : "warn"]] : [])];
}
function calm(s){
  const c = checksOf(s), known = (s.apps || []).filter(a => c?.ok[a.name] != null).length;
  const apps = !s.apps ? "" : !c ? "App checks unknown" : c.loading ? "Checking the apps…" : known < s.apps.length ? `${known} of ${s.apps.length} apps checked` : s.apps.some(a => !c.ok[a.name]) ? "" : `All ${known} apps are up`;
  return [apps, s.errors.Alertmanager ? "alerts unknown" : s.alerts && !s.alerts.length ? "no alerts" : ""].filter(Boolean).join(" · ").replace(/^./, x => x.toUpperCase());
}
function Home({s, q, setQ, pick}){
  const box = useRef(), wide = useWide(), wrong = trouble(s), ok = calm(s), blind = s.errors.Prometheus || s.errors.Alertmanager;
  useEffect(() => { if (wide) box.current.focus({preventScroll:true}); }, []);   // on a phone this would open the keyboard
  const submit = e => { e.preventDefault(); if (q.trim()) open(pick ? pick.url : "https://www.google.com/search?q=" + encodeURIComponent(q.trim()), "_blank", "noreferrer"); };
  return html`<section class="scene home ${wrong.some(w => !w[2]) ? "alarm" : wrong.length ? "warn" : blind ? "lost" : "quiet"} ${blind ? "blind" : ""} ${s.view === "apps" ? "" : "brief"}"><${Hills}/><${Clock} w=${s.weather}/>
    <form class="ask" onSubmit=${submit}><input ref=${box} class="find" type="search" enterkeyhint="go" placeholder="Find an app or search the web" aria-label="Find an app or search the web" autocomplete="off" value=${q} onInput=${e => setQ(e.target.value)}/>
      ${q.trim() && html`<div class="hint" role="status">${pick ? `Enter opens ${pick.name}` : "No app matches. Enter searches Google"}</div>`}</form>
    <${Alerts} wrong=${wide || s.view === "apps" ? wrong : wrong.filter(w => w[1] !== "status")}/>${ok && html`<p class="calm">${ok}</p>`}</section>`;
}

// ---------- page ----------
function Calendar(){
  const d = useNow(), day = d.toDateString(), y = d.getFullYear(), m = d.getMonth(), lead = (new Date(y, m, 1).getDay() + 6) % 7, weeks = Math.ceil((lead + new Date(y, m + 1, 0).getDate()) / 7);
  return html`<table class="cal"><thead><tr>${["Mo","Tu","We","Th","Fr","Sa","Su"].map(n => html`<th>${n}</th>`)}</tr></thead><tbody>${Array.from({length:weeks}, (_, w) => html`<tr>${Array.from({length:7}, (_, i) => {
    const c = new Date(y, m, 1 - lead + w*7 + i), it = c.toDateString() === day;
    return html`<td class=${c.getMonth() === m ? "" : "other"}>${it ? html`<span class="now" aria-current="date">${c.getDate()}</span>` : c.getDate()}</td>`; })}</tr>`)}</tbody></table>`;
}
const Key = () => html`<div class="keys strips"><span>24 hours:</span>${[["up", "Up"], ["some", "Partly up"], ["out", "Down"], ["", "No data"]].map(([c, n]) => html`<span key=${n}><i class="hour ${c}"/>${n}</span>`)}</div>`;
const month = () => new Date().toLocaleDateString("en-GB", {month:"long", year:"numeric"});
const asked = new URLSearchParams(location.search).get("on") || "", fromHash = () => { try { return decodeURIComponent(location.hash.slice(1)); } catch { return ""; } };
function App(){
  const s = useAll(), wide = useWide(), [q, setQ] = useState(""), [on, setOn] = useState(asked), [hash, setHash] = useState(fromHash);
  useEffect(() => { const f = () => setHash(fromHash()); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  const apps = s.apps || [], c = checksOf(s), places = a => s.places?.[a.name] || a.on || [], text = q.trim().toLowerCase(), rows = !wide && s.view === "status";
  const hit = n => n.toLowerCase().includes(text), named = apps.filter(a => hit(a.name) || hit(a.group)), found = named.filter(a => !on || !(wide || rows) || places(a).includes(on));
  // An app whose name starts with what was typed wins over one that merely contains it.
  const pick = text ? found.find(a => a.name.toLowerCase().startsWith(text)) || found.find(a => hit(a.name)) || found[0] : null;
  const count = {}; for (const a of apps) for (const m of places(a)) count[m] = (count[m] || 0) + 1;
  if (on) count[on] ||= 0;   // kept when its count drops to none, so the filter in use can always be undone
  const place = m => { const to = m === on ? "" : m, u = new URL(location.href); if (to) u.searchParams.set("on", to); else u.searchParams.delete("on"); history.replaceState(null, "", u); setOn(to); };
  const One = wide ? Tile : rows ? Status : Launch, one = a => html`<${One} key=${a.name} a=${a} st=${state(a, c)} c=${c} on=${places(a)} pick=${a === pick}/>`, cls = wide ? "tiles" : rows ? "items" : "launcher";
  const down = named.filter(a => state(a, c).down), groups = [...new Set(found.map(a => a.group))], shown = apps.find(a => a.name === hash);
  const filter = html`<${Chips} label="Show apps by machine" picked=${on ? [on] : []} onPick=${p => place(p.at(-1) || on)} items=${Object.entries(count).sort((a,b) => b[1] - a[1]).map(([m, n]) => ({name:m, count:n}))}/>`;
  return html`<${Home} s=${s} q=${q} setQ=${setQ} pick=${pick}/>
    <${Tabs} label="Part of the page" items=${[{id:"apps", name:"Open"}, {id:"status", name:"Status", bad:apps.some(a => state(a, c).down)}]} value=${s.view} onPick=${showView}/>
    ${apps.length > 0 && (wide || rows) && html`<div class="places"><h3>Filter by machine</h3>${filter}</div>`}
    ${apps.length > 0 && (wide || rows) && html`<${Key}/>`}
    ${!s.apps && html`<${Card}><${Empty}>${waiting(s.errors, "the app list")}<//><//>`}
    ${(wide || rows) && down.length > 0 && html`<div id="part-status"><${Card} title="Down now" class="view"><div class=${cls}>${down.map(one)}</div><//></div>`}
    ${!text && !(on && wide) && !rows && apps.length > 0 && html`<div class="top view"><${Card} title="Most used"><div class=${cls}>${apps.filter(a => a.top).sort((a,b) => a.top - b.top).map(one)}</div><//>${wide && html`<${Card} title=${month()}><${Calendar}/><//>`}</div>`}
    ${groups.map(g => { const list = found.filter(a => a.group === g && !((wide || rows) && down.includes(a))); return list.length > 0 && html`<${Card} key=${g} title=${g} class="view"><div class=${cls}>${list.map(one)}</div><//>`; })}
    ${s.apps && !found.length && html`<${Card}><${Empty}>No app matches${on && !text ? ` on ${on}` : ""}<//><//>`}
    ${!wide && !rows && !text && apps.length > 0 && html`<${More} title=${month()}><${Calendar}/><//>`}
    <${Sheet} open=${!!shown} label=${shown?.name} onClose=${() => { dropHash(); setHash(""); }}>${shown && html`<${Details} a=${shown} s=${s}/>`}<//>`;
}
begin(["apps", "status"], {apps:null, checks:null, places:null, alerts:null, weather:null});
render(html`<${App}/>`, document.getElementById("page"));

source("the app list", "apps", loadApps, 60000).then(() => source("where apps run", "places", loadPlaces, 60000));
source("Prometheus", "checks", loadChecks, 30000);
source("Alertmanager", "alerts", () => getJSON("/api/alerts"), 30000);
source("weather", "weather", loadWeather, 900000);
