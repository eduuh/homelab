// The Media page: what is playing and downloading, what is new, what is coming, and the room left.
import {html, render, useState} from "./preact.js";
import {begin, getState, source, useAll, useWide, waiting} from "./store.js";
import {left, pace, release} from "./sources.js";
import {Card, Empty, Gauge, Glyph, Icon, LineChart, Long, Row, Stats} from "./ui.js";
import {Hero, Strip, Views} from "./hero.js";

// ---------- loading ----------
const episode = (s, e) => `S${String(s ?? 0).padStart(2,"0")}E${String(e ?? 0).padStart(2,"0")}`;
// One poster per show. Jellyfin serves posters without a login, so its key stays out of the page.
async function loadRecent(){
  const seen = new Set();
  return (await getJSON("/api/recent")).Items.filter(i => { const id = i.SeriesId || i.Id; return !seen.has(id) && seen.add(id); }).slice(0, 14).map(i => {
    const id = i.SeriesId || i.Id, name = i.SeriesName || i.Name, tag = i.SeriesId ? i.SeriesPrimaryImageTag : i.ImageTags?.Primary;
    return {id, name, title:i.SeriesId ? `${name}: ${i.Name}` : name, url:`https://jellyfin.eduuh.com/web/#/details?id=${encodeURIComponent(id)}`,
      img:tag && `https://jellyfin.eduuh.com/Items/${encodeURIComponent(id)}/Images/Primary?maxWidth=300&quality=85&tag=${encodeURIComponent(tag)}`,
      when:ago(Date.parse(i.DateCreated) / 1000), sub:i.SeriesId ? episode(i.ParentIndexNumber, i.IndexNumber) : i.ProductionYear || "Film"};
  });
}
// Monitored episodes and films that are not downloaded yet, one poster per show and day. Loaded apart, so one still
// shows while the other is down.
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const loadDue = what => getJSON(`/api/upcoming/${what}?start=${key(day(-1))}&end=${key(day(31))}`);
function coming({shows, films}){
  const first = key(day(0)), last = key(day(29)), poster = i => i?.find(x => x.coverType === "poster")?.remoteUrl;
  const label = k => k === first ? "Today" : k === key(day(1)) ? "Tomorrow" : new Date(k + "T00:00").toLocaleDateString("en-GB", {weekday:"short", day:"numeric", month:"short"});
  const out = {};
  for (const e of (shows || []).filter(e => !e.hasFile && e.airDateUtc).sort((a,b) => a.airDateUtc.localeCompare(b.airDateUtc))){
    const on = key(new Date(e.airDateUtc)); if (on < first || on > last) continue;
    const had = out["s" + e.seriesId];
    if (had){ if (had.on === on) had.more++; continue; }
    out["s" + e.seriesId] = {on, more:0, name:e.series.title, title:`${e.series.title}: ${e.title}`, url:`https://sonarr.eduuh.com/series/${encodeURIComponent(e.series.titleSlug)}`, img:poster(e.series.images), sub:episode(e.seasonNumber, e.episodeNumber)};
  }
  for (const f of (films || []).filter(f => !f.hasFile)){
    const [on, kind] = [[f.digitalRelease,"Digital"], [f.physicalRelease,"Disc"], [f.inCinemas,"Cinema"]].filter(([d]) => d).map(([d,k]) => [d.slice(0,10), k]).filter(([d]) => d >= first && d <= last).sort()[0] || [];
    if (on) out["f" + f.id] = {on, more:0, name:f.title, title:f.title, url:`https://radarr.eduuh.com/movie/${encodeURIComponent(f.titleSlug)}`, img:poster(f.images)?.replace("/t/p/original/", "/t/p/w342/"), sub:kind};
  }
  return Object.entries(out).sort((a,b) => a[1].on.localeCompare(b[1].on)).slice(0, 14).map(([id, f]) => ({...f, id, when:label(f.on), sub:f.more ? `${f.sub} +${f.more}\u00a0more` : f.sub}));
}
async function loadDownloads(){
  const [q, h] = await Promise.all([getJSON("/api/downloads"), getJSON("/api/unpacking")]);
  if (!q.queue || !h.history) throw new Error(q.error || h.error || "unexpected answer");
  return {queue:q.queue, moving:q.queue.status === "Downloading", done:h.history.slots};
}
const loadWatching = async () => (await getJSON("/api/watching")).filter(s => s.NowPlayingItem);
const net = (dir, app, w) => `sum(rate(container_network_${dir}_bytes_total{namespace="media",pod=~"${app}-.*",interface="eth0"}[${w}])) * 8`;
const STREAM = net("transmit", "jellyfin", "5m"), FETCH = net("receive", "sabnzbd", "5m");
const POOLS = {"media-storage":"Mini PC", "media-vm":"Desktop", "media-thinkpad":"ThinkPad", "media-bulk":"Big hard drive"};
async function loadMedia(){
  const end = Math.floor(now()/300)*300, range = async q => ((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end-DAY}&end=${end}&step=300`)).data.result[0]?.values || []).map(([t,v]) => [t,+v]);
  const vol = m => prom(`max by (persistentvolumeclaim)(kubelet_volume_stats_${m}_bytes{namespace="media",persistentvolumeclaim=~"${Object.keys(POOLS).join("|")}"})`);
  const [out, got, sent, cpu, used, cap, stats] = await Promise.all([
    range(STREAM), range(FETCH),
    prom('sum(increase(container_network_transmit_bytes_total{namespace="media",pod=~"jellyfin-.*",interface="eth0"}[24h]))'),
    prom('sum(rate(container_cpu_usage_seconds_total{namespace="media",container="jellyfin"}[5m]))'),
    vol("used"), vol("capacity"), getJSON("/api/downloaded").catch(() => ({}))   // SABnzbd reports its own failure
  ]);
  const of = (rs, k) => +(rs.find(r => r.metric.persistentvolumeclaim === k)?.value[1] ?? NaN);
  return {out, got, sent:+(sent[0]?.value[1] || 0), cpu:+(cpu[0]?.value[1] || 0), stats:stats.day == null ? getState().media?.stats : stats,
    pools:Object.entries(POOLS).map(([k,name]) => ({name, used:of(used,k), cap:of(cap,k)})).filter(p => p.cap)};
}

// ---------- the top ----------
const FULL_POOL = .9, playing = s => (s.watching || []).filter(w => !w.PlayState?.IsPaused), failures = s => (s.downloads?.done || []).filter(d => d.status === "Failed");
const itemName = i => i.SeriesName ? `${i.SeriesName}${i.IndexNumber != null ? ` ${episode(i.ParentIndexNumber, i.IndexNumber)}` : ""}` : i.Name;
// Disks with no figures just now, such as those of a machine that is down.
const lacks = m => Object.values(POOLS).filter(n => !m.pools.some(p => p.name === n));
function Top({s}){
  const on = playing(s), d = s.downloads, m = s.media, free = m?.pools.reduce((a, p) => a + p.cap - p.used, 0), bad = failures(s), full = (m?.pools || []).filter(p => p.used / p.cap > FULL_POOL);
  const wrong = [...(bad.length ? [[bad.length === 1 ? `${release(bad[0].name)} failed to download` : `${bad.length} downloads failed`, "now"]] : []), ...(full.length ? [[`${full.map(p => p.name).join(" and ")} ${full.length === 1 ? "is" : "are"} almost full`, "space", "warn"]] : [])];
  const known = s.watching || d, lost = s.errors.Jellyfin && s.errors.SABnzbd, held = s.watching?.length || 0;   // held: only counts while none of them plays
  const title = lost ? "Unknown" : !known ? "Loading…" : on.length ? "Playing" : d?.moving ? "Downloading" : held ? "Paused" : "Quiet";
  // Says that nothing happens only for what did answer.
  const idle = [s.watching && !held && !s.errors.Jellyfin && "nobody is watching", d && !s.errors.SABnzbd && "nothing is downloading"].filter(Boolean).join(" and ");
  const why = [on.length === 1 ? `${on[0].UserName || "Someone"} is watching ${itemName(on[0].NowPlayingItem)}` : on.length ? `${on.length} people are watching` : held ? `${held} paused` : "", d?.moving ? `${d.queue.noofslots} ${d.queue.noofslots === 1 ? "download" : "downloads"} at ${pace(d.queue)}` : ""].filter(Boolean), quiet = idle && idle[0].toUpperCase() + idle.slice(1);
  return html`<${Hero} page="Media" from="SABnzbd" cls=${known && !lost ? "quiet" : "lost"} title=${title} why=${lost ? known ? "Showing the last data received" : "" : why.join(" · ") || quiet} short=${lost ? null : on.length ? why[0] : d?.moving ? `${d.queue.noofslots} at ${pace(d.queue)}` : null} wrong=${wrong}>
    ${m && html`<${Strip} items=${[["Room left", m.pools.length ? big(free) + (lacks(m).length ? "+" : "") : "–"], ["Downloaded today", m.stats ? big(m.stats.day) : "–"]]}/>`}<//>`;
}

// ---------- now ----------
const quality = w => w >= 3200 ? "4K" : w >= 2200 ? "1440p" : w >= 1600 ? "1080p" : w >= 1100 ? "720p" : "SD";
function streamInfo(s){
  const i = s.NowPlayingItem, t = s.TranscodingInfo, conv = s.PlayState?.PlayMethod === "Transcode" && t;
  const video = conv && !t.IsVideoDirect, w = video && t.Width ? t.Width : i.Width;
  const rate = conv && t.Bitrate ? t.Bitrate : (i.MediaStreams || []).filter(m => m.Type === "Video" || m.Index === s.PlayState?.AudioStreamIndex).reduce((a,m) => a + (m.BitRate || 0), 0);
  return [w && i.Type !== "Audio" ? quality(w) : "", rate ? `about ${mbps(rate)}` : "",
    video && i.Type !== "Audio" ? "converting video, extra work" : conv && !t.IsAudioDirect ? "converting sound" : "playing as is"].filter(Boolean).join(" · ");
}
// Remembers which picture failed, so a new one in the same place gets its own try.
function Poster({img}){
  const [lost, setLost] = useState();
  return html`<div class="poster"><${Icon} name="film"/>${img && img !== lost && html`<img alt="" loading="lazy" referrerpolicy="no-referrer" src=${img} onError=${() => setLost(img)}/>`}</div>`;
}
function Show({s}){
  const i = s.NowPlayingItem, len = i.RunTimeTicks, pos = s.PlayState?.PositionTicks || 0;
  return html`<div class="show"><${Poster} img="https://jellyfin.eduuh.com/Items/${encodeURIComponent(i.SeriesId || i.AlbumId || i.Id)}/Images/Primary?maxWidth=250"/>
    <div class="txt"><div class="n">${itemName(i)}</div><div class="sub">${s.UserName || "Someone"} on ${s.DeviceName || s.Client}</div>
      ${len > 0 && html`<div class="bar"><i style="width:${Math.min(100, 100 * pos / len)}%"/></div>`}
      <div class="sub"><b>${s.PlayState?.IsPaused ? "Paused" : len ? `${Math.max(0, Math.round((len - pos) / 6e8))} min left` : "Live"}</b> · ${streamInfo(s)}</div></div></div>`;
}
const Watching = ({s}) => html`<${Card} title="Watching now" note=${s.watching?.length > 1 && s.watching.length} stale=${s.watching && s.errors.Jellyfin}>${!s.watching ? html`<${Empty}>${waiting(s.errors, "Jellyfin")}<//>`
  : s.watching.length ? s.watching.map(w => html`<${Show} key=${w.Id} s=${w}/>`) : html`<div class="items"><${Row} icon="tv" color="#9aa1ab" name="Nobody is watching" sub="Open Jellyfin" href="https://jellyfin.eduuh.com"/></div>`}<//>`;
function Downloads({s}){
  const d = s.downloads;
  if (!d) return html`<${Card} title="Downloads"><${Empty}>${waiting(s.errors, "SABnzbd")}<//><//>`;
  const {slots, noofslots, status} = d.queue, rest = noofslots - Math.min(4, slots.length), order = [...d.done].sort((a, b) => (b.status === "Failed") - (a.status === "Failed"));
  return html`<${Card} title="Downloads" note=${noofslots > 1 && noofslots} stale=${s.errors.SABnzbd}><div class="items">
      ${slots.slice(0, 4).map((x, n) => html`<${Row} key=${x.nzo_id || x.filename} icon="down" color=${d.moving && n === 0 ? "#5aa5f5" : "#9aa1ab"} name=${release(x.filename)} title=${x.filename} pct=${+x.percentage || 0} sub=${d.moving && n === 0 ? `${pace(d.queue)} · ${left(x.timeleft)} left` : status === "Paused" ? "Paused" : "Waiting its turn"}/>`)}
      ${!slots.length && html`<${Row} icon="check" color="#3ecf6e" name="Nothing is downloading" sub=${order.length ? "" : "A finished download leaves this list once Sonarr or Radarr has filed it"}/>`}</div>
    ${rest > 0 && html`<p class="sub">${rest} more in the queue</p>`}
    ${order.length > 0 && html`<h3 class="next">Finished</h3><div class="items"><${Long} items=${order} first=${5} noun="downloads">${x => { const bad = x.status === "Failed", end = ["Completed","Failed"].includes(x.status);
      return html`<${Row} key=${x.nzo_id || x.name} icon=${bad ? "alert" : end ? "check" : "box"} color=${bad ? "#ff8a8a" : end ? "#3ecf6e" : "#5aa5f5"} bad=${bad} name=${release(x.name)} title=${x.name} sub=${[bad ? `Failed ${ago(x.completed)}` : end ? `Done ${ago(x.completed)}` : x.status, big(x.bytes), x.fail_message].filter(Boolean).join(" · ")}/>`; }}<//></div>`}<//>`;
}
const YouTube = () => html`<${Card} title="YouTube"><div class="items"><${Row} icon="down" name="Save a video with MeTube" sub="Paste a link, pick a quality, press Add. Choose MP4 for editors that dislike WebM" href="https://metube.eduuh.com"/></div>
  <p class="sub where">Saved on station's 2TB hard drive, owned by <b>dush</b>: <code>/srv/k8s-bulk/metube-metube-videos</code></p><//>`;

// ---------- posters ----------
const Film = ({f, soon}) => html`<a class="film" href=${f.url} target="_blank" rel="noreferrer" title=${f.title}><${Poster} img=${f.img}/>${soon && html`<span class="when">${f.when}</span>`}<span class="n">${f.name}</span><span class="sub">${f.sub}${!soon && html`<span class="clause">${f.when}</span>`}</span></a>`;
const Wall = ({title, list, soon, none, wait, stale}) => { const first = useWide() ? 14 : 12; return html`<${Card} title=${title} stale=${stale}>${!list ? html`<${Empty}>${wait}<//>` : list.length ? html`<div class="wall">${list.slice(0, first).map(f => html`<${Film} key=${f.id} f=${f} soon=${soon}/>`)}</div>` : html`<${Empty}>${none}<//>`}<//>`; };

// ---------- room ----------
function Space({s}){
  const m = s.media;
  if (!m) return html`<${Card} title="Room left for media"><${Empty}>${waiting(s.errors, "Media traffic")}<//><//>`;
  const max = niceMax(Math.max(1e6, ...[...m.out, ...m.got].map(p => p[1]))), stale = s.errors["Media traffic"];
  return html`<div class="half"><${Card} title="Room left for media" stale=${stale}><div class="gauges">${m.pools.map(p => html`<${Gauge} key=${p.name} name=${p.name} value="${big(p.cap - p.used)} free" pct=${100 * p.used / p.cap} bad=${p.used / p.cap > FULL_POOL} sub="${Math.round(100 * p.used / p.cap)}% of ${big(p.cap)} used"/>`)}</div>${lacks(m).length > 0 && html`<p class="sub foot">No figures for ${lacks(m).join(", ")}.</p>`}<//>
    <${Card} title="Downloaded" stale=${stale}>${m.stats ? html`<${Stats} items=${[[big(m.stats.day), "Today"], [big(m.stats.week), "This week"], [big(m.stats.month), "This month"]]}/>` : html`<${Empty}>${waiting(s.errors, "SABnzbd")}<//>`}
      <h3>Jellyfin</h3><${Stats} items=${[[big(m.sent), "Streamed in 24 hours"], [m.cpu.toFixed(2), "CPU cores now"]]}/><//></div>
    <${Card} title="Traffic in Mbps, last 24 hours" stale=${stale}><${LineChart} id="flow" cls="roomy" from=${now() - DAY} max=${max} text=${mbps} tick=${v => +(v / 1e6).toFixed(1)} label="Streaming and download traffic over the last 24 hours"
      lines=${[{name:"Streaming", color:"#9887ef", pts:m.out, now:m.out.at(-1)?.[1] || 0}, {name:"Downloading", color:"#d28e05", pts:m.got, now:m.got.at(-1)?.[1] || 0}]}/><//>`;
}

function App(){
  const s = useAll(), soon = s.shows || s.films ? coming(s) : null, gap = s.errors.Sonarr || s.errors.Radarr, partly = !s.shows || !s.films, few = useWide() && !(soon?.length > 3);   // few leave room for another card beside them
  return html`<${Top} s=${s}/><${Views} views=${[
    {id:"now", name:"Now", bad:failures(s).length > 0, cls:"now", body:html`<${Watching} s=${s}/><${Downloads} s=${s}/>${!few && html`<${YouTube}/>`}`},
    {id:"new", name:"New", body:html`<${Wall} title="Recently added" list=${s.recent} none="Nothing added yet" wait=${waiting(s.errors, "Recently added")} stale=${s.recent && s.errors["Recently added"]}/>`},
    {id:"soon", name:"Coming", cls:few ? "half few" : "", body:html`<${Wall} title="Next 30 days" soon list=${(gap || partly) && !soon?.length ? null : soon} none="Nothing due in the next 30 days" wait=${waiting(s.errors, "Sonarr", "Radarr")} stale=${soon?.length && gap}/>${few && html`<${YouTube}/>`}`},
    {id:"space", name:"Space", bad:s.media?.pools.some(p => p.used / p.cap > FULL_POOL), body:html`<${Space} s=${s}/>`}]}/>`;
}
begin(["now", "new", "soon", "space"], {watching:null, downloads:null, recent:null, shows:null, films:null, media:null});
render(html`<${App}/>`, document.getElementById("page"));

source("Jellyfin", "watching", loadWatching, 5000);
source("SABnzbd", "downloads", loadDownloads, 5000);
// Its own name, or the list of who is watching would clear its errors.
source("Recently added", "recent", loadRecent, 300000);
source("Sonarr", "shows", () => loadDue("shows"), 900000);
source("Radarr", "films", () => loadDue("films"), 900000);
source("Media traffic", "media", loadMedia, 60000);
