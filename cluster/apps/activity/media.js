// The Media page: what is playing and downloading, what is new, what is coming, and the room left.
import {html, render, useState} from "./preact.js";
import {begin, source, useAll, useWide, waiting} from "./store.js";
import {left, loadDownloads, loadWatching, pace, release} from "./sources.js";
import {Card, Dots, Empty, Gauge, Glyph, Icon, LineChart, Long, Row, Stats} from "./ui.js";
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
  return {out, got, sent:sent[0] ? +sent[0].value[1] : null, cpu:cpu[0] ? +cpu[0].value[1] : null, stats:stats.day == null ? null : stats,
    pools:Object.entries(POOLS).map(([k,name]) => ({name, used:of(used,k), cap:of(cap,k)})).filter(p => p.cap)};
}

// ---------- the top ----------
const FULL_POOL = .9, playing = s => (s.watching || []).filter(w => !w.PlayState?.IsPaused), failures = s => (s.downloads?.done || []).filter(d => d.status === "Failed" && now() - d.completed < 2*DAY);   // an older failure is in the list, but no news
const itemName = i => i.SeriesName ? `${i.SeriesName}${i.IndexNumber != null ? ` ${episode(i.ParentIndexNumber, i.IndexNumber)}` : ""}` : i.Name;
// Disks with no figures just now, such as those of a machine that is down.
const lacks = m => Object.values(POOLS).filter(n => !m.pools.some(p => p.name === n));
function Top({s}){
  const m = s.media, free = m?.pools.reduce((a, p) => a + p.cap - p.used, 0), bad = failures(s), full = (m?.pools || []).filter(p => p.used / p.cap > FULL_POOL);
  const wrong = [...(bad.length ? [[bad.length === 1 ? `${release(bad[0].name)} failed to download` : `${bad.length} downloads failed`, "now#downloads"]] : []), ...(full.length ? [[`${full.map(p => p.name).join(" and ")} ${full.length === 1 ? "is" : "are"} almost full`, "space", "warn"]] : [])];
  // Only what answers now counts: an old answer would show a film or a download that may be over.
  const silent = ["Jellyfin", "SABnzbd"].filter(n => s.errors[n]), seen = !s.errors.Jellyfin && s.watching, d = !s.errors.SABnzbd && s.downloads;
  const on = seen ? playing(s) : [], held = seen ? seen.length - on.length : 0, n = d ? d.queue.noofslots : 0, many = `${n} ${n === 1 ? "download" : "downloads"}`, stopped = d?.queue?.status === "Paused" && n > 0;
  const title = on.length ? "Playing" : d?.moving ? "Downloading" : silent.length ? "Unknown" : !seen || !d ? "Loading…" : held || stopped ? "Paused" : "Quiet";
  const idle = [seen && !seen.length && "nobody is watching", d && !n && "nothing is downloading"].filter(Boolean).join(" and ");
  const why = [on.length === 1 ? `${on[0].UserName || "Someone"} is watching ${itemName(on[0].NowPlayingItem)}` : on.length ? `${on.length} people are watching` : held ? `${held} paused` : "",
    d?.moving ? `${many} at ${pace(d.queue)}` : n ? `${many} ${stopped ? "paused" : "waiting"}` : ""].filter(Boolean);
  const say = [...(why.length ? why : idle ? [idle[0].toUpperCase() + idle.slice(1)] : []), silent.length && `${why.length || idle ? "no" : "No"} answer from ${silent.join(" or ")}`].filter(Boolean).join(" · ");
  return html`<${Hero} page="Media" from=${["Jellyfin", "SABnzbd"]} cls=${/Unknown|Loading/.test(title) ? "lost" : "quiet"} title=${title} why=${say} short=${on.length ? why[0] : d?.moving ? `${n} at ${pace(d.queue)}` : null} wrong=${wrong}>
    ${m && html`<${Strip} items=${[["Room left", m.pools.length ? big(free) + (lacks(m).length ? "+" : "") : "–", s.errors["Media traffic"]], ["Downloaded today", m.stats ? big(m.stats.day) : "–", s.errors["Media traffic"]]]}/>`}<//>`;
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
      <div class="sub"><${Dots} parts=${[html`<b>${s.PlayState?.IsPaused ? "Paused" : len ? `${Math.max(0, Math.round((len - pos) / 6e8))} min left` : "Live"}</b>`, ...streamInfo(s).split(" · ")]}/></div></div></div>`;
}
const Watching = ({s}) => html`<${Card} title="Watching now" note=${s.watching?.length > 1 && s.watching.length} stale=${s.watching && s.errors.Jellyfin}>${!s.watching ? html`<${Empty}>${waiting(s.errors, "Jellyfin")}<//>`
  : s.watching.length ? s.watching.map(w => html`<${Show} key=${w.Id} s=${w}/>`) : html`<div class="items"><${Row} icon="tv" color="#9aa1ab" name="Nobody is watching" sub="Open Jellyfin" href="https://jellyfin.eduuh.com"/></div>`}<//>`;
function Downloads({s}){
  const d = s.downloads;
  if (!d) return html`<${Card} id="downloads" title="Downloads"><${Empty}>${waiting(s.errors, "SABnzbd")}<//><//>`;
  const {slots, noofslots, status} = d.queue, rest = noofslots - Math.min(4, slots.length), active = d.moving && (slots.find(x => x.status === "Downloading") || slots[0]), order = [...d.done].sort((a, b) => (b.status === "Failed") - (a.status === "Failed"));
  return html`<${Card} id="downloads" title="Downloads" note=${noofslots > 1 && noofslots} stale=${s.errors.SABnzbd}><div class="items">
      ${slots.slice(0, 4).map(x => html`<${Row} key=${x.nzo_id || x.filename} icon="down" color=${x === active ? "#5aa5f5" : "#9aa1ab"} name=${release(x.filename)} title=${x.filename} working=${x === active} pct=${+x.percentage || 0} sub=${x === active ? `${pace(d.queue)} · ${left(x.timeleft)} left` : [status === "Paused" ? "Paused" : "Waiting its turn", +x.percentage > 0 && `${Math.round(x.percentage)}% done`].filter(Boolean).join(" · ")}/>`)}
      ${!slots.length && html`<${Row} icon="check" color="#3ecf6e" name="Nothing is downloading" sub=${order.length ? "" : "A finished download leaves this list once Sonarr or Radarr has filed it"}/>`}</div>
    ${rest > 0 && html`<p class="sub">${rest} more in the queue</p>`}
    ${d.unpacking.length > 0 && html`<h3 class="next">Being unpacked</h3><div class="items">${d.unpacking.map(x => html`<${Row} key=${x.nzo_id || x.name} icon="box" working name=${release(x.name)} title=${x.name} sub="${x.status} · ${big(x.bytes)}"/>`)}</div>`}
    ${order.length > 0 && html`<h3 class="next">Finished</h3><div class="items"><${Long} items=${order} first=${5} noun="downloads">${x => { const bad = x.status === "Failed";
      return html`<${Row} key=${x.nzo_id || x.name} icon=${bad ? "alert" : "check"} color=${bad ? "#ff8a8a" : "#3ecf6e"} bad=${bad} name=${release(x.name)} title=${x.name} sub=${[`${bad ? "Failed" : "Done"} ${ago(x.completed)}`, big(x.bytes), x.fail_message].filter(Boolean).join(" · ")}/>`; }}<//></div>`}<//>`;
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
  return html`<div class="half"><${Card} title="Room left for media" stale=${stale}><div class="gauges">${m.pools.map(p => html`<${Gauge} key=${p.name} name=${p.name} value="${big(p.cap - p.used)} free" pct=${100 * p.used / p.cap} bad=${p.used / p.cap > FULL_POOL} sub=${p.used / p.cap < .005 ? "Nothing on it yet" : `${Math.round(100 * p.used / p.cap)}% of ${big(p.cap)} used`}/>`)}</div>${lacks(m).length > 0 && html`<p class="sub foot">No figures for ${lacks(m).join(", ")}.</p>`}<//>
    <div><${Card} title="Downloaded" class="view" stale=${stale}>${m.stats ? html`<${Stats} items=${[[big(m.stats.day), "Today"], [big(m.stats.week), "This week"], [big(m.stats.month), "This month"]]}/>` : html`<${Empty}>${waiting(s.errors, "SABnzbd")}<//>`}<//>
      <${Card} title="Jellyfin" class="view" stale=${stale}><${Stats} items=${[[m.sent == null ? "–" : big(m.sent), "Streamed in 24 hours"], [m.cpu == null ? "–" : m.cpu.toFixed(2), "CPU cores now"]]}/><//></div></div>
    <${Card} title="Traffic in Mbps, last 24 hours" stale=${stale}><${LineChart} id="flow" cls="roomy" from=${now() - DAY} max=${max} text=${mbps} tick=${v => +(v / 1e6).toFixed(1)} label="Streaming and download traffic over the last 24 hours"
      lines=${[{name:"Streaming", color:"#9887ef", pts:m.out, now:m.out.at(-1)?.[1]}, {name:"Downloading", color:"#d28e05", pts:m.got, now:m.got.at(-1)?.[1]}]}/><//>`;
}

function App(){
  const s = useAll(), soon = s.shows || s.films ? coming(s) : null, gap = s.errors.Sonarr || s.errors.Radarr, partly = !s.shows || !s.films, few = useWide() && !(soon?.length > 3);   // few leave room for another card beside them
  return html`<${Top} s=${s}/><${Views} views=${[
    {id:"now", name:"Now", bad:failures(s).length > 0, cls:"now", body:html`<${Watching} s=${s}/><${Downloads} s=${s}/>${!few && html`<${YouTube}/>`}`},
    {id:"new", name:"New", body:html`<${Wall} title="Recently added" list=${s.recent} none="Nothing added yet" wait=${waiting(s.errors, "Recently added")} stale=${s.recent && s.errors["Recently added"]}/>`},
    {id:"soon", name:"Coming", cls:few ? "half few" : "", body:html`<${Wall} title="Next 30 days" soon list=${(gap || partly) && !soon?.length ? null : soon} none="Nothing due in the next 30 days" wait=${waiting(s.errors, "Sonarr", "Radarr")} stale=${soon?.length && gap}/>${few && html`<${YouTube}/>`}`},
    {id:"space", name:"Space", bad:s.media?.pools.some(p => p.used / p.cap > FULL_POOL) && "warn", body:html`<${Space} s=${s}/>`}]}/>`;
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
