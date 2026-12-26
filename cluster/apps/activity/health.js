// The Health page: is anything wrong, and is everything that protects the lab still working?
import {html, render} from "./preact.js";
import {begin, getState, showView, source, useAll, useWide, waiting} from "./store.js";
import {Card, Empty, Gauge, Glyph, Icon, Long, Raw, Row, Timeline} from "./ui.js";
import {Hero, Views} from "./hero.js";
import {alertTitle, words} from "./sources.js";

// ---------- loading ----------
const REPOS = ["siderolabs/talos","fluxcd/flux2","longhorn/longhorn","kubernetes/kubernetes","immich-app/immich","jellyfin/jellyfin","seerr-team/seerr","cert-manager/cert-manager","metallb/metallb","kubernetes/ingress-nginx","external-secrets/external-secrets","goauthentik/authentik"];
const CERT_DAYS = 14;   // cert-manager renews well before 14 days, so less means renewal is broken
const LATE = {"weekly-backup":194*3600}, late = job => LATE[job] || 26*3600;   // the limits LonghornDailyBackupStale alerts on
const JOBS = 'cronjob=~"postgres-backup|etcd-snapshot|daily-backup|weekly-backup"';
const CLEARED = 1798057627;   // hides what fired before the 2026-12-23 cleanup; raise it to clear the list again
const REAL = 'alertstate="firing", alertname!~"Watchdog|InfoInhibitor"', SLOT = 1800;
const FIRED = `max by (alertname, severity, namespace)(max_over_time(timestamp(ALERTS{${REAL}})[7d:1m]) > ${CLEARED})`;

async function load(){
  const [ready, cpu, mem, disk, ran, made, vols, rebuild, parts, certs, checks, apps] = await Promise.all([
    prom('max by (node)(kube_node_status_condition{condition="Ready",status="true"})'),
    prom('100 * avg by (nodename)(sum without (mode)(rate(node_cpu_seconds_total{mode!~"idle|iowait"}[5m])) * on(instance) group_left(nodename) node_uname_info)'),
    prom('max by (nodename)(100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * on(instance) group_left(nodename) node_uname_info)'),
    prom('max by (nodename)(100 * (1 - node_filesystem_avail_bytes{mountpoint="/var"} / node_filesystem_size_bytes{mountpoint="/var"}) * on(instance) group_left(nodename) node_uname_info)'),
    prom(`max by (namespace, cronjob)(kube_cronjob_status_last_successful_time{${JOBS}})`), prom(`max by (namespace, cronjob)(kube_cronjob_created{${JOBS}})`),
    prom('max by (pvc, state)(longhorn_volume_robustness{state=~"healthy|degraded|faulted"} == 1)'), prom("max by (pvc)(longhorn_engine_rebuild_progress)"),
    prom("max by (customresource_kind, name, ready)(gotk_resource_info)"),
    prom("min by (name)(certmanager_certificate_expiration_timestamp_seconds)"), prom("min by (app)(probe_success)"), getJSON("/apps.json")
  ]);
  if (!ready.length) throw new Error("no node metrics");
  const at = (rs, n) => { const r = rs.find(r => r.metric.nodename === n); return r ? +r.value[1] : null; }, id = m => `${m.namespace}/${m.cronjob}`;
  const last = Object.fromEntries(ran.map(r => [id(r.metric), +r.value[1]])), link = Object.fromEntries(apps.map(a => [a.labels.app, a.labels.__link]));
  return {
    nodes:ready.map(r => { const n = r.metric.node; return {name:n, ready:r.value[1] === "1", CPU:at(cpu, n), Memory:at(mem, n), Disk:at(disk, n)}; }).sort((a,b) => a.name.localeCompare(b.name)),
    backups:made.map(r => { const t = last[id(r.metric)], job = r.metric.cronjob; return {job, ns:r.metric.namespace, last:t, late:now() - (t || +r.value[1]) > late(job)}; }).sort((a,b) => b.late - a.late || (a.last || 0) - (b.last || 0)),
    healthy:vols.filter(r => r.metric.state === "healthy").map(r => r.metric.pvc).sort(),
    sick:vols.filter(r => r.metric.state !== "healthy").map(r => ({pvc:r.metric.pvc, lost:r.metric.state === "faulted", pct:rebuild.find(x => x.metric.pvc === r.metric.pvc)?.value[1]})).sort((a,b) => b.lost - a.lost || (+b.pct || -1) - (+a.pct || -1)),
    // "Unknown" is a change being applied right now, which is not a problem.
    flux:parts.map(r => ({name:`${r.metric.customresource_kind} ${r.metric.name}`, ok:r.metric.ready === "True", busy:r.metric.ready === "Unknown"})).sort((a,b) => a.ok - b.ok || a.busy - b.busy || a.name.localeCompare(b.name)),
    certs:certs.map(r => ({name:r.metric.name, days:Math.floor((+r.value[1] - now()) / DAY)})).sort((a,b) => a.days - b.days),
    checked:checks.length, total:apps.length, apps:apps.map(a => ({name:a.labels.app, url:a.labels.__link, up:checks.find(c => c.metric.app === a.labels.app)?.value[1]})), down:checks.filter(r => r.value[1] === "0").map(r => ({name:r.metric.app, url:link[r.metric.app] || "/apps"}))
  };
}
const loadAlerts = async () => (await getJSON("/api/alerts")).sort((a,b) => (b.labels.severity === "critical") - (a.labels.severity === "critical") || b.startsAt.localeCompare(a.startsAt));
async function loadPast(){
  const end = Math.floor(now() / SLOT) * SLOT + SLOT, t0 = Math.max(end - 7*DAY, CLEARED), groups = {};
  const [last, runs] = await Promise.all([prom(FIRED),
    getJSON(`/api/prom/query_range?query=${encodeURIComponent(`max by (alertname, severity)(max_over_time(ALERTS{${REAL}}[30m]))`)}&start=${Math.ceil(t0 / SLOT) * SLOT + SLOT}&end=${end}&step=${SLOT}`)]);
  for (const r of last){
    const m = r.metric, g = groups[m.alertname + "/" + m.severity] ||= {name:m.alertname, severity:m.severity, at:0, ns:[], spans:[]};
    g.at = Math.max(g.at, +r.value[1]); if (m.namespace) g.ns.push(m.namespace);
  }
  // Each sample says whether it fired in the half hour before it; neighbours join into one bar.
  for (const {metric:m, values} of runs.data.result){
    const g = groups[m.alertname + "/" + m.severity]; if (!g) continue;
    for (const [t] of values){ const s = g.spans.at(-1); if (s && t - SLOT <= s[1]) s[1] = t; else g.spans.push([t - SLOT, t]); }
    const s = g.spans.at(-1); if (s) s[1] = Math.max(s[0], Math.min(s[1], g.at));
  }
  for (const g of Object.values(groups)) if (!g.spans.length) g.spans.push([g.at, g.at]);   // fired only outside the sampled slots
  return {t0, list:Object.values(groups).sort((a,b) => b.at - a.at)};
}
// GitHub allows few questions an hour, so one project may be missing for a while; its last known release stays.
async function loadReleases(){
  const got = await Promise.allSettled(REPOS.map(r => getJSON("/api/release/" + r))), had = getState().releases || [];
  if (got.every(g => g.status === "rejected")) throw got[0].reason;
  return got.flatMap((g, i) => g.status === "fulfilled" ? [{repo:REPOS[i], tag:g.value.tag_name, at:Date.parse(g.value.published_at) / 1000}] : had.filter(h => h.repo === REPOS[i])).sort((a,b) => b.at - a.at);
}

// ---------- the checks ----------
const safe = u => /^https?:/.test(u) ? u : "https://alertmanager.eduuh.com";
const critical = a => a.labels.severity === "critical";
const JOB = b => b.job === "postgres-backup" ? `${b.ns[0].toUpperCase()}${b.ns.slice(1)} database` : {"daily-backup":"Volumes, daily", "weekly-backup":"Volumes, weekly", "etcd-snapshot":"Cluster state (etcd)"}[b.job] || b.job;
// One line per check: name, icon, figure, words, state, the view and card that explain it. No answer is grey, never green,
// and neither is an old one: what was wrong stays wrong until something says otherwise.
function checks({d, alerts, errors}){
  const one = (name, icon, view, n, bad, badText, okText, grave) => n ? {name, icon, view, n:bad || n, words:bad ? badText : okText, cls:bad ? grave ? "bad" : "warn" : "good"} : {name, icon, view, n:"–", words:"No data", cls:""};
  const lost = d?.sick.filter(v => v.lost).length, stuck = d?.flux.filter(f => !f.ok && !f.busy).length, off = d?.nodes.filter(n => !n.ready).length, late = d?.backups.filter(b => b.late).length, cert = d?.certs[0]?.days, full = d?.nodes.filter(isFull).length;
  return [
    alerts ? {name:"Alerts", icon:"bell", view:"now", n:alerts.length, words:"firing", cls:!alerts.length ? "good" : alerts.some(critical) ? "bad" : "warn"} : one("Alerts", "bell", "now"),
    d && d.checked < d.total && !d.down.length ? {name:"Apps", icon:"apps", view:"apps", n:d.total - d.checked, words:"not checked", cls:"warn"} : one("Apps", "apps", "apps", d?.checked, d?.down.length, "down", "up", true),
    one("Machines", "server", "now", d?.nodes.length, off || full, off ? "not ready" : "almost full", "ready", off),
    one("Backups", "clock", "backups", d?.backups.length, late, "overdue", "on time", true),
    one("Volumes", "db", "backups", d && d.healthy.length + d.sick.length, d?.sick.length, lost ? "without a good copy" : "short of a copy", "healthy", lost),
    one("Git", "git", "apps", d?.flux.length, stuck, "not in sync", "in sync", true),
    cert == null ? one("Certificates", "lock", "backups") : {name:"Certificates", icon:"lock", view:"backups", n:cert, words:cert < CERT_DAYS ? "days left, not renewing" : "days left", cls:cert < CERT_DAYS ? "warn" : "good"}]
    .map(c => ({...c, source:c.name === "Alerts" ? "Alertmanager" : "Prometheus"})).map(c => errors[c.source] && c.cls === "good" ? {...c, cls:"", words:c.name === "Certificates" ? c.words : `${c.words} earlier`} : c);
}
const isFull = n => ["Memory", "Disk"].some(k => n[k] >= FULL);
const HUE = {good:"#3ecf6e", warn:"#f5b041", bad:"#ff5c5c", "":"#7d8590"};
// "Machines, Git and certificates": Git is a name, the others are words.
const names = (list, start) => list.map((c, i) => (c.name === "Git" || start && !i ? c.name : c.name.toLowerCase()) + (i < list.length - 2 ? ", " : i === list.length - 2 ? " and " : "")).join("");
// On a phone what is wrong comes first, one line each, and what is fine is a small grid below. On a wide screen they are lamps on a desk.
function Check({c, alone}){
  const wide = useWide();
  return html`<button type="button" class="check ${c.cls} ${alone ? "alone" : ""}" onClick=${() => showView(c.view, c.name.toLowerCase())}>${wide ? html`<${Raw} as="svg" class="lamp" viewBox="0 0 120 110" aria-hidden="true" code='<path d="M60 80v26M44 108h32" stroke="#0c1422" stroke-width="6" stroke-linecap="round"/><circle class="glow" cx="60" cy="46" r="45"/><circle class="face" cx="60" cy="46" r="34"/>'/><${Icon} name=${c.icon}/>` : html`<${Glyph} icon=${c.icon} color=${HUE[c.cls]}/>`}
    <span class="cap"><b>${c.name}</b><i>${c.n}</i><span>${c.words}</span></span>${!wide && html`<${Icon} name="next" class="ic go"/>`}</button>`;
}
function Top({s}){
  const {d, alerts, errors, view} = s, lost = errors.Prometheus || errors.Alertmanager, list = checks(s), wide = useWide(), sick = list.filter(c => c.cls === "bad" || c.cls === "warn"), grave = sick.some(c => c.cls === "bad"), unsure = list.filter(c => !c.cls);
  // One source not answering does not hide what the other one says is broken right now.
  const known = lost && sick.some(c => c.cls === "bad" && !errors[c.source]);
  const [cls, title] = known ? ["alarm", "Needs attention"] : lost ? ["lost", "Unknown"] : !d || !alerts ? ["lost", "Loading…"] : grave ? ["alarm", "Needs attention"] : sick.length || unsure.length ? ["warn", "Worth a look"] : ["quiet", "All good"];
  const say = c => c.name === "Alerts" ? `${c.n} ${c.n === 1 ? "alert" : "alerts"} firing` : c.name === "Git" ? `${c.n} ${c.n === 1 ? "change" : "changes"} from git not in sync` : c.name === "Certificates" ? "A certificate is not renewing" : `${c.n} ${c.n === 1 ? c.name.toLowerCase().replace(/s$/, "") : c.name.toLowerCase()} ${c.words}`;
  const gap = unsure.length > 0 && `o ${unsure.some(c => c.n === "–") ? "" : "new "}data for ${names(unsure)}`;
  const why = lost && !known ? d ? "Showing the last data received" : "Some checks did not answer" : !known && (!d || !alerts) ? "" : [...sick.map(say), ...(gap ? ["n" + gap] : [])].join(" · ") || "No alerts, every app is up and backups are on time";
  // On a phone what is fine shrinks to one line as soon as something is not, so the alerts below stay in reach.
  const fine = wide || !sick.length ? [] : list.filter(c => c.cls === "good");
  const order = wide ? list : [...sick.sort((a, b) => (b.cls === "bad") - (a.cls === "bad")), ...list.filter(c => !sick.length && !sick.includes(c))];
  return html`<${Hero} page="Health" from=${["Prometheus", "Alertmanager"]} cls=${cls} title=${title} why=${why} short=${sick.length > 1 ? `${sick.length} checks need a look` : null}>${(d || alerts) && html`<div class="checks ${view === "now" ? "" : "off"} ${sick.length ? "" : "calm"}"><div class="desk"/>${order.map(c => html`<${Check} key=${c.name} c=${c} alone=${c === order.at(-1) && order.length % 2 === 1}/>`)}${fine.length > 0 && html`<p class="fine"><${Icon} name="check"/><span>${names(fine, true)} ${fine.length === 1 && !/s$/.test(fine[0].name) ? "is" : "are"} fine</span></p>`}${!wide && sick.length > 0 && gap && html`<p class="fine none"><${Icon} name="alert"/><span>N${gap}</span></p>`}</div>`}<//>`;
}

// ---------- now ----------
const Alerting = ({s}) => html`<${Card} id="alerts" title="Alerts now" note=${s.alerts?.length > 1 && s.alerts.length} stale=${s.alerts && s.errors.Alertmanager}>${!s.alerts ? html`<${Empty}>${waiting(s.errors, "Alertmanager")}<//>` : html`<div class="items">
  ${s.alerts.map(a => html`<${Row} key=${a.fingerprint} icon="alert" color=${critical(a) ? "#ff5c5c" : "#f5b041"} label=${a.labels.severity} title=${a.labels.alertname} href=${safe(a.generatorURL)} name=${alertTitle(a)}
    sub=${html`<span class=${critical(a) ? "bad" : "wait"}>${critical(a) ? "Critical" : "Warning"}</span> · started ${ago(Date.parse(a.startsAt) / 1000)}${a.labels.namespace && html` <span class="clause">in ${a.labels.namespace}</span>`}`}/>`)}
  ${!s.alerts.length && html`<${Row} icon="check" color="#3ecf6e" name="No alerts" sub="Nothing is firing"/>`}</div>`}<//>`;
const small = v => v == null ? "–" : html`${Math.round(v)}<small>%</small>`;
const Machines = ({s}) => html`<${Card} id="machines" title="Machines" stale=${s.d && s.errors.Prometheus}>${!s.d ? html`<${Empty}>${waiting(s.errors, "Prometheus")}<//>` : html`<div class="machines">${s.d.nodes.map(n => html`<a class="mach" key=${n.name} href="#${n.name}"><div class="row"><b class=${n.ready ? "" : "bad"}>${machine(n.name)}${n.ready ? "" : ", not ready"}</b><${Icon} name="next" class="ic go"/></div>
  <div class="uses">${["CPU","Memory","Disk"].map(k => html`<div key=${k} class=${k !== "CPU" && n[k] >= FULL ? "full" : ""}><span class="sub">${k}</span><b class="fig">${small(n[k])}</b><div class="bar"><i style="width:${n[k] || 0}%"/></div></div>`)}</div></a>`)}</div>`}<//>`;

// ---------- backups, storage and certificates ----------
const share = (a, b) => Math.max(1, Math.min(100, 100 * a / b));
// With an address a square opens it, where there is a pointer fine enough to hit one.
function Squares({list, label}){
  const wide = useWide(), links = wide && list.some(l => l[3]);
  return html`<div class="grid" role=${links ? "group" : "img"} aria-label=${label}>${list.map(([name, cls, state, url]) => links ? html`<a key=${name} class="sq ${cls}" href=${url} target="_blank" rel="noreferrer" aria-label="${name}: ${state}" data-tip="${name}: ${state}"/>` : html`<span key=${name} class="sq ${cls}" data-tip="${name}: ${state}"/>`)}</div>`;
}
const copy = v => v.lost ? "No good copy" : v.pct == null ? "Waiting to rebuild" : `Rebuilding, ${Math.round(v.pct)}%`;
function Safety({s}){
  const d = s.d;
  if (!d) return html`<${Card} title="Time since each backup"><${Empty}>${waiting(s.errors, "Prometheus")}<//><//>`;
  const all = d.healthy.length + d.sick.length, stale = s.errors.Prometheus;
  return html`<div class="half"><${Card} id="backups" title="Time since each backup" stale=${stale}>${d.backups.length ? html`<p class="sub lead">A full bar means it is overdue</p><div class="gauges">${d.backups.map(b => html`<${Gauge} key="${b.ns}/${b.job}" name=${JOB(b)} bad=${b.late} value=${b.last ? `${ago(b.last)}${b.late ? ", overdue" : ""}` : b.late ? "Never" : "Not run yet"} pct=${b.last ? share(now() - b.last, late(b.job)) : b.late ? 100 : 0}/>`)}</div>` : html`<p class="bad">No backup job metrics</p>`}<//>
    <div><${Card} id="volumes" title="Storage volumes" class="view" stale=${stale}>${all ? html`<div class="items">${d.sick.map(v => html`<${Row} key=${v.pvc} icon="db" color=${v.lost ? "#ff5c5c" : "#f5b041"} name=${v.pvc} bad=${v.lost} sub=${v.lost ? "No good copy" : v.pct == null ? "Waiting to rebuild its second copy" : "Rebuilding its second copy"} working=${v.pct != null} pct=${+v.pct}/>`)}
        <${Row} icon="check" color="#3ecf6e" name="${d.sick.length ? d.healthy.length : `All ${all}`} volumes healthy" sub="Every copy is in place"/></div>
        <${Squares} label="${all} volumes, ${d.sick.length} short of a copy" list=${[...d.sick.map(v => [v.pvc, v.lost ? "bad" : "warn", copy(v)]), ...d.healthy.map(p => [p, "", "healthy"])]}/>` : html`<p class="bad">No Longhorn metrics</p>`}<//>
      <${Certs} s=${s}/></div></div>`;
}
// Renewed long before they run out, so a bar would say little.
const Certs = ({s}) => { const d = s.d; return html`<${Card} id="certificates" title="Certificates" class="view" stale=${s.errors.Prometheus}>${d.certs.length ? html`<div class="items">${d.certs.map(c => html`<${Row} key=${c.name} icon="lock" color=${c.days < CERT_DAYS ? "#f5b041" : "#3ecf6e"} name=${c.name} sub=${c.days < CERT_DAYS ? "Should have been renewed by now" : "Renews by itself"} fig=${html`${c.days}<small> days left</small>`}/>`)}</div>` : html`<p class="bad">No certificate metrics</p>`}<//>`; };

// ---------- apps, git and releases ----------
function Parts({s}){
  const d = s.d, wide = useWide();
  if (!d) return html`<${Card} title="Apps"><${Empty}>${waiting(s.errors, "Prometheus")}<//><//>`;
  const wait = d.flux.filter(f => !f.ok), unseen = d.total - d.checked, stale = s.errors.Prometheus;
  return html`<div class="half"><${Card} id="apps" title="Apps" stale=${stale}><div class="items">${d.down.map(a => html`<${Row} key=${a.name} icon="alert" color="#ff5c5c" bad name=${a.name} sub="Down" href="/apps?view=status#${encodeURIComponent(a.name)}"/>`)}
        ${unseen > 0 && html`<${Row} icon="alert" color="#f5b041" name="${unseen} of ${d.total} not checked" sub="No answer from their checks"/>`}
        <${Row} icon=${d.down.length || unseen ? "apps" : "check"} color=${d.down.length || unseen ? "#9aa1ab" : "#3ecf6e"} name=${d.down.length || unseen ? "Every app" : `All ${d.total} apps are up`} sub="Uptime, speed and machine for each" href="/apps?view=status"/></div>
      <${Squares} label="${d.total} apps, ${d.down.length} down" list=${[...d.apps].sort((a, b) => (b.up === "0") - (a.up === "0")).map(a => [a.name, a.up === "1" ? "" : a.up === "0" ? "bad" : "off", a.up === "1" ? "up" : a.up === "0" ? "down" : "not checked", a.url])}/><//>
    <div><${Card} id="git" title="Changes from git" class="view" stale=${stale}>${d.flux.length ? html`<div class="items">${wait.map(f => html`<${Row} key=${f.name} icon=${f.busy ? "cycle" : "alert"} color=${f.busy ? "#5aa5f5" : "#ff5c5c"} bad=${!f.busy} name=${f.name} sub=${f.busy ? "Being applied" : "Not ready"}/>`)}
        <${Row} icon="check" color="#3ecf6e" name=${wait.length ? `${d.flux.length - wait.length} parts up to date` : `All ${d.flux.length} parts up to date`} sub="What Flux applies. The changes themselves are on Activity" href="/?view=changes"/></div>
      <${Squares} label="${d.flux.length} parts, ${wait.length} not up to date" list=${d.flux.map(f => [f.name, f.ok ? "" : f.busy ? "busy" : "bad", f.ok ? "up to date" : f.busy ? "being applied" : "not ready"])}/>` : html`<p class="bad">No Flux metrics</p>`}<//>
    <${Card} title="Latest releases" class="view" note=${s.releases?.length < REPOS.length ? `${REPOS.length - s.releases.length} not answering` : "of what we run"} stale=${s.releases && s.errors["Latest releases"]}>${s.releases ? html`<div class="charts"><${Long} items=${s.releases} first=${wide ? 3 : 6} noun="releases">${r => { const name = r.repo.split("/")[1], fresh = now() - r.at < 7*DAY;
      return html`<a class="chart ${fresh ? "new" : "old"}" key=${r.repo} href="https://github.com/${r.repo}/releases" target="_blank" rel="noreferrer"><b>${name}${fresh && html` <em class="tag">New</em>`}</b><span class="sub"><span class="num">${r.tag.replace(/^(version\/|controller-|helm-chart-)/, "")}</span> · <span class="clause">${ago(r.at)}</span></span></a>`; }}<//></div>` : html`<${Empty}>${waiting(s.errors, "Latest releases")}<//>`}<//></div></div>`;
}

// ---------- past alerts ----------
function Past({s}){
  const wide = useWide(), p = s.past;
  if (!p) return html`<${Card} title="Past alerts"><${Empty}>${waiting(s.errors, "past alerts")}<//><//>`;
  const {t0, list} = p, len = now() - t0, x = t => (t - t0) / len * 100, at = t => new Date(t*1000).toLocaleString("en-GB", {weekday:"short", hour:"2-digit", minute:"2-digit"});
  const firing = g => s.alerts?.some(a => a.labels.alertname === g.name && a.labels.severity === g.severity);
  const day = new Date(t0*1000); day.setHours(24,0,0,0); const days = [];
  for (; day / 1000 < now(); day.setDate(day.getDate() + 1)) days.push(day / 1000);
  const span = ([a, b]) => b - a < 2 * SLOT ? "Under an hour" : `About ${dur(b - a).replace(/ 0 min$/, "")}`;
  return html`<${Card} title=${t0 === CLEARED ? `Alerts since ${new Date(t0*1000).toLocaleDateString("en-GB", {day:"numeric", month:"long"})}` : "Alerts, last 7 days"} stale=${s.errors["past alerts"]}>
    ${list.length ? html`<div class="keys"><span><i class="sw" style="background:var(--red)"/>Critical</span><span><i class="sw" style="background:var(--amber)"/>Warning</span></div>
      <div class="tl"><div class="axis">${days.filter(t => x(t) > 6 && x(t) < 86).map(t => html`<span key=${t} style="left:${x(t)}%">${new Date(t*1000).toLocaleDateString("en-GB", {weekday:"short", day:"numeric"})}</span>`)}<span style="left:100%">Now</span></div></div>
      <${Long} items=${list} first=${wide ? 12 : 8} noun="alerts">${g => { const ns = [...new Set(g.ns)].sort().join(", "), grave = g.severity === "critical", full = g.name + (ns ? ` in ${ns}` : ""), shown = words(g.name) + (grave && list.some(o => o !== g && o.name === g.name) ? ", critical" : "");
        return html`<${Timeline} key="${g.name}/${g.severity}" icon=${grave ? "alert" : "bell"} name=${shown} kind=${/, critical$/.test(shown) ? "" : g.severity} title=${full} about=${full} noun="times" last=${firing(g) ? html`<span class=${grave ? "bad" : "wait"}>${s.errors.Alertmanager ? "Was firing" : "Firing"}</span>` : ago(g.at)}
          runs=${g.spans.map(([a, b]) => ({id:a, from:x(a), to:x(b), cls:grave ? "bad" : "warned", when:at(a), what:span([a, b])}))}/>`; }}<//>`
    : html`<div class="items"><${Row} icon="check" color="#3ecf6e" name="Nothing fired"/></div>`}<//>`;
}

function App(){
  const s = useAll(), d = s.d, by = Object.fromEntries(checks(s).map(c => [c.name, c.cls])), bad = (...n) => ["bad", "warn"].find(c => n.some(x => by[x] === c));
  return html`<${Top} s=${s}/><${Views} views=${[
    {id:"now", name:"Now", bad:bad("Alerts", "Machines"), body:html`<${Alerting} s=${s}/><${Machines} s=${s}/>`},
    {id:"backups", name:"Backups", bad:bad("Backups", "Volumes", "Certificates"), body:html`<${Safety} s=${s}/>`},
    {id:"apps", name:"Apps", bad:bad("Apps", "Git"), body:html`<${Parts} s=${s}/>`},
    {id:"past", name:"Past", body:html`<${Past} s=${s}/>`}]}/>`;
}
begin(["now", "backups", "apps", "past"], {d:null, alerts:null, past:null, releases:null});
render(html`<${App}/>`, document.getElementById("page"));

source("Prometheus", "d", load, 30000);
source("Alertmanager", "alerts", loadAlerts, 30000);
source("past alerts", "past", loadPast, 300000);
source("Latest releases", "releases", loadReleases, 3600000);
