// The Media page: what is playing and downloading, what is new, what is coming, and the room left.
import {useState} from "react";
import {type Data, page, source} from "../store";
import {PageRoot, useData} from "../page";
import {useWide, waiting} from "../hooks";
import {DAY, type Point, ago, big, getJSON, mbps, niceMax, now, prom, type Sample} from "../site";
import {jellyfin, left, pace, release, sabnzbd} from "../sources";
import {Card, Dots, Empty, type Flag, Gauge, Icon, LineChart, Long, Row, Stats} from "../ui";
import {Hero, Strip, Views} from "../hero";
import css from "../media.css?inline";

// ---------- loading ----------
// A poster on a wall: something added, or something due.
interface Film { id: string; name: string; title: string; url: string; img?: string; when: string; sub: string | number }
const episode = (s?: number, e?: number) => `S${String(s ?? 0).padStart(2,"0")}E${String(e ?? 0).padStart(2,"0")}`;
// One poster per show. Jellyfin serves posters without a login, so its key stays out of the page.
async function loadRecent(): Promise<Film[]>{
  const seen = new Set();
  return (await getJSON("/api/recent")).Items.filter((i: any) => { const id = i.SeriesId || i.Id; return !seen.has(id) && seen.add(id); }).slice(0, 14).map((i: any) => {
    const id = i.SeriesId || i.Id, name = i.SeriesName || i.Name, tag = i.SeriesId ? i.SeriesPrimaryImageTag : i.ImageTags?.Primary;
    return {id, name, title:i.SeriesId ? `${name}: ${i.Name}` : name, url:`https://jellyfin.eduuh.com/web/#/details?id=${encodeURIComponent(id)}`,
      img:tag && `https://jellyfin.eduuh.com/Items/${encodeURIComponent(id)}/Images/Primary?maxWidth=300&quality=85&tag=${encodeURIComponent(tag)}`,
      when:ago(Date.parse(i.DateCreated) / 1000), sub:i.SeriesId ? episode(i.ParentIndexNumber, i.IndexNumber) : i.ProductionYear || "Film"};
  });
}
// The parts of Sonarr's and Radarr's calendars that are read here.
interface Image { coverType: string; remoteUrl?: string }
interface Episode { hasFile: boolean; airDateUtc?: string; seriesId: number; title: string; seasonNumber: number; episodeNumber: number; series: {title: string; titleSlug: string; images?: Image[]} }
interface Movie { hasFile: boolean; id: number; title: string; titleSlug: string; images?: Image[]; digitalRelease?: string; physicalRelease?: string; inCinemas?: string }
// Monitored episodes and films that are not downloaded yet, one poster per show and day. Loaded apart, so one still
// shows while the other is down.
const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const loadDue = <T,>(what: string) => getJSON<T[]>(`/api/upcoming/${what}?start=${key(day(-1))}&end=${key(day(31))}`);
function coming({shows, films}: {shows: Episode[] | null; films: Movie[] | null}): Film[]{
  const first = key(day(0)), last = key(day(29)), poster = (i?: Image[]) => i?.find(x => x.coverType === "poster")?.remoteUrl;
  const label = (k: string) => k === first ? "Today" : k === key(day(1)) ? "Tomorrow" : new Date(k + "T00:00").toLocaleDateString("en-GB", {weekday:"short", day:"numeric", month:"short"});
  const out: Record<string, {on: string; more: number; name: string; title: string; url: string; img?: string; sub: string}> = {};
  for (const e of (shows || []).filter(e => !e.hasFile && e.airDateUtc).sort((a,b) => a.airDateUtc!.localeCompare(b.airDateUtc!))){
    const on = key(new Date(e.airDateUtc!)); if (on < first || on > last) continue;
    const had = out["s" + e.seriesId];
    if (had){ if (had.on === on) had.more++; continue; }
    out["s" + e.seriesId] = {on, more:0, name:e.series.title, title:`${e.series.title}: ${e.title}`, url:`https://sonarr.eduuh.com/series/${encodeURIComponent(e.series.titleSlug)}`, img:poster(e.series.images), sub:episode(e.seasonNumber, e.episodeNumber)};
  }
  for (const f of (films || []).filter(f => !f.hasFile)){
    const [on, kind] = [[f.digitalRelease,"Digital"], [f.physicalRelease,"Disc"], [f.inCinemas,"Cinema"]].filter(([d]) => d).map(([d,k]) => [d!.slice(0,10), k!]).filter(([d]) => d >= first && d <= last).sort()[0] || [];
    if (on) out["f" + f.id] = {on, more:0, name:f.title, title:f.title, url:`https://radarr.eduuh.com/movie/${encodeURIComponent(f.titleSlug)}`, img:poster(f.images)?.replace("/t/p/original/", "/t/p/w342/"), sub:kind};
  }
  return Object.entries(out).sort((a,b) => a[1].on.localeCompare(b[1].on)).slice(0, 14).map(([id, f]) => ({...f, id, when:label(f.on), sub:f.more ? `${f.sub} +${f.more}\u00a0more` : f.sub}));
}
// What Sonarr and Radarr have filed. They take it out of SABnzbd's history, so without them a finished download is gone from here.
interface Import { date: string; downloadId?: string; sourceTitle: string; data: {size?: string}; series?: {title: string; titleSlug: string}; episode?: {seasonNumber: number; episodeNumber: number}; movie?: {title: string; titleSlug: string; year?: number} }
interface Filed { id: string; name: string; full: string; at: number; bytes: number; href: string }
async function loadFiled(what: "shows" | "films"): Promise<Filed[]>{
  const {records} = await getJSON<{records?: Import[]}>(`/api/filed/${what}`), out = new Map<string, {of: Import; at: number; bytes: number; files: number}>();
  if (!records) throw new Error("unexpected answer");
  // A season pack is one download with a record for each episode.
  for (const r of records){
    const id = r.downloadId || `${r.sourceTitle} ${r.date}`, had = out.get(id), bytes = +(r.data.size || 0);
    if (had){ had.bytes += bytes; had.files++; } else out.set(id, {of:r, at:Date.parse(r.date) / 1000, bytes, files:1});
  }
  return [...out].map(([id, {of:r, at, bytes, files}]) => {
    const e = r.episode, name = r.series ? `${r.series.title}${!e ? "" : files > 1 ? ` S${String(e.seasonNumber).padStart(2,"0")}, ${files} episodes` : ` ${episode(e.seasonNumber, e.episodeNumber)}`}` : r.movie ? `${r.movie.title}${r.movie.year ? ` ${r.movie.year}` : ""}` : release(r.sourceTitle);
    return {id, name, full:r.sourceTitle, at, bytes, href:r.series ? `https://sonarr.eduuh.com/series/${encodeURIComponent(r.series.titleSlug)}` : r.movie ? `https://radarr.eduuh.com/movie/${encodeURIComponent(r.movie.titleSlug)}` : `https://${what === "shows" ? "sonarr" : "radarr"}.eduuh.com/activity/history`};
  });
}
const net = (dir: string, app: string, w: string) => `sum(rate(container_network_${dir}_bytes_total{namespace="media",pod=~"${app}-.*",interface="eth0"}[${w}])) * 8`;
const STREAM = net("transmit", "jellyfin", "5m"), FETCH = net("receive", "sabnzbd", "5m");
const POOLS: Record<string, string> = {"media-storage":"Mini PC", "media-vm":"Desktop", "media-thinkpad":"ThinkPad", "media-bulk":"Big hard drive"};
interface Downloaded { day: number; week: number; month: number }
interface Pool { name: string; used: number; cap: number }
interface Traffic { out: Point[]; got: Point[]; sent: number | null; cpu: number | null; stats: Downloaded | null; pools: Pool[] }
async function loadMedia(): Promise<Traffic>{
  const end = Math.floor(now()/300)*300, range = async (q: string) => ((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end-DAY}&end=${end}&step=300`)).data.result[0]?.values || []).map(([t,v]: [number, string]): Point => [t,+v]);
  const vol = (m: string) => prom(`max by (persistentvolumeclaim)(kubelet_volume_stats_${m}_bytes{namespace="media",persistentvolumeclaim=~"${Object.keys(POOLS).join("|")}"})`);
  const [out, got, sent, cpu, used, cap, stats] = await Promise.all([
    range(STREAM), range(FETCH),
    prom('sum(increase(container_network_transmit_bytes_total{namespace="media",pod=~"jellyfin-.*",interface="eth0"}[24h]))'),
    prom('sum(rate(container_cpu_usage_seconds_total{namespace="media",container="jellyfin"}[5m]))'),
    vol("used"), vol("capacity"), getJSON<Partial<Downloaded>>("/api/downloaded").catch((): Partial<Downloaded> => ({}))   // SABnzbd reports its own failure
  ]);
  const of = (rs: Sample[], k: string) => +(rs.find(r => r.metric.persistentvolumeclaim === k)?.value[1] ?? NaN);
  return {out, got, sent:sent[0] ? +sent[0].value[1] : null, cpu:cpu[0] ? +cpu[0].value[1] : null, stats:stats.day == null ? null : stats as Downloaded,
    pools:Object.entries(POOLS).map(([k,name]) => ({name, used:of(used,k), cap:of(cap,k)})).filter(p => p.cap)};
}

export const media = page(["now", "new", "soon", "space"], {
  watching: jellyfin,
  downloads: sabnzbd,
  // Its own name, or the list of who is watching would clear its errors.
  recent: source("media-recent", "Recently added", loadRecent, 300000),
  shows: source("media-shows", "Sonarr", () => loadDue<Episode>("shows"), 900000),
  films: source("media-films", "Radarr", () => loadDue<Movie>("films"), 900000),
  filedShows: source("media-filed-shows", "Sonarr's history", () => loadFiled("shows"), 300000),
  filedFilms: source("media-filed-films", "Radarr's history", () => loadFiled("films"), 300000),
  media: source("media-media", "Media traffic", loadMedia, 60000),
});
export type MediaState = Data<typeof media["sources"]>;
type Session = NonNullable<MediaState["watching"]>[number];

// ---------- the top ----------
const FULL_POOL = .9, playing = (s: MediaState) => (s.watching || []).filter(w => !w.PlayState?.IsPaused), failures = (s: MediaState) => (s.downloads?.done || []).filter(d => d.status === "Failed" && now() - d.completed < 2*DAY);   // an older failure is in the list, but no news
const itemName = (i: Session["NowPlayingItem"]) => i.SeriesName ? `${i.SeriesName}${i.IndexNumber != null ? ` ${episode(i.ParentIndexNumber, i.IndexNumber)}` : ""}` : i.Name;
// Disks with no figures just now, such as those of a machine that is down.
const lacks = (m: Traffic) => Object.values(POOLS).filter(n => !m.pools.some(p => p.name === n));
function Top({s}: {s: MediaState}){
  const m = s.media, free = m?.pools.reduce((a, p) => a + p.cap - p.used, 0), bad = failures(s), full = (m?.pools || []).filter(p => p.used / p.cap > FULL_POOL);
  const wrong: [string, string, string?][] = [...(bad.length ? [[bad.length === 1 ? `${release(bad[0].name)} failed to download` : `${bad.length} downloads failed`, "now#downloads"] as [string, string]] : []), ...(full.length ? [[`${full.map(p => p.name).join(" and ")} ${full.length === 1 ? "is" : "are"} almost full`, "space", "warn"] as [string, string, string]] : [])];
  // Only what answers now counts: an old answer would show a film or a download that may be over.
  const silent = ["Jellyfin", "SABnzbd"].filter(n => s.errors[n]), seen = !s.errors.Jellyfin ? s.watching : null, d = !s.errors.SABnzbd ? s.downloads : null;
  const on = seen ? playing(s) : [], held = seen ? seen.length - on.length : 0, n = d ? d.queue.noofslots : 0, many = `${n} ${n === 1 ? "download" : "downloads"}`, stopped = d?.queue?.status === "Paused" && n > 0;
  const title = on.length ? "Playing" : d?.moving ? "Downloading" : silent.length ? "Unknown" : !seen || !d ? "Loading…" : held || stopped ? "Paused" : "Quiet";
  const idle = [seen && !seen.length && "nobody is watching", d && !n && "nothing is downloading"].filter(Boolean).join(" and ");
  const why = [on.length === 1 ? `${on[0].UserName || "Someone"} is watching ${itemName(on[0].NowPlayingItem)}` : on.length ? `${on.length} people are watching` : held ? `${held} paused` : "",
    d?.moving ? `${many} at ${pace(d.queue)}` : n ? `${many} ${stopped ? "paused" : "waiting"}` : ""].filter(Boolean);
  const say = [...(why.length ? why : idle ? [idle[0].toUpperCase() + idle.slice(1)] : []), silent.length && `${why.length || idle ? "no" : "No"} answer from ${silent.join(" or ")}`].filter(Boolean).join(" · ");
  return <Hero page="Media" from={["Jellyfin", "SABnzbd"]} cls={/Unknown|Loading/.test(title) ? "lost" : "quiet"} title={title} why={say} short={on.length ? why[0] : d?.moving ? `${n} at ${pace(d.queue)}` : null} wrong={wrong}>
    {m && <Strip items={[["Room left", m.pools.length ? big(free!) + (lacks(m).length ? "+" : "") : "–", s.errors["Media traffic"]], ["Downloaded today", m.stats ? big(m.stats.day) : "–", s.errors["Media traffic"]]]}/>}</Hero>;
}

// ---------- now ----------
const quality = (w: number) => w >= 3200 ? "4K" : w >= 2200 ? "1440p" : w >= 1600 ? "1080p" : w >= 1100 ? "720p" : "SD";
function streamInfo(s: Session){
  const i = s.NowPlayingItem, t = s.TranscodingInfo, conv = s.PlayState?.PlayMethod === "Transcode" && t;
  const video = conv && !t.IsVideoDirect, w = video && t.Width ? t.Width : i.Width;
  const rate = conv && t.Bitrate ? t.Bitrate : (i.MediaStreams || []).filter(m => m.Type === "Video" || m.Index === s.PlayState?.AudioStreamIndex).reduce((a, m) => a + (m.BitRate || 0), 0);
  return [w && i.Type !== "Audio" ? quality(w) : "", rate ? `about ${mbps(rate)}` : "",
    video && i.Type !== "Audio" ? "converting video, extra work" : conv && !t.IsAudioDirect ? "converting sound" : "playing as is"].filter(Boolean).join(" · ");
}
// Remembers which picture failed, so a new one in the same place gets its own try.
function Poster({img}: {img?: string}){
  const [lost, setLost] = useState<string>();
  return <div className="poster"><Icon name="film"/>{img && img !== lost && <img alt="" loading="lazy" referrerPolicy="no-referrer" src={img} onError={() => setLost(img)}/>}</div>;
}
function Show({s}: {s: Session}){
  const i = s.NowPlayingItem, len = i.RunTimeTicks || 0, pos = s.PlayState?.PositionTicks || 0;
  return <div className="show"><Poster img={`https://jellyfin.eduuh.com/Items/${encodeURIComponent(i.SeriesId || i.AlbumId || i.Id)}/Images/Primary?maxWidth=250`}/>
    <div className="txt"><div className="n">{itemName(i)}</div><div className="sub">{s.UserName || "Someone"} on {s.DeviceName || s.Client}</div>
      {len > 0 && <div className="bar"><i style={{width:`${Math.min(100, 100 * pos / len)}%`}}/></div>}
      <div className="sub"><Dots parts={[<b>{s.PlayState?.IsPaused ? "Paused" : len ? `${Math.max(0, Math.round((len - pos) / 6e8))} min left` : "Live"}</b>, ...streamInfo(s).split(" · ")]}/></div></div></div>;
}
const Watching = ({s}: {s: MediaState}) => <Card title="Watching now" note={(s.watching?.length ?? 0) > 1 && s.watching!.length} stale={s.watching && s.errors.Jellyfin}>{!s.watching ? <Empty>{waiting(s.errors, "Jellyfin")}</Empty>
  : s.watching.length ? s.watching.map(w => <Show key={w.Id} s={w}/>) : <div className="items"><Row icon="tv" color="#9aa1ab" name="Nobody is watching" sub="Open Jellyfin" href="https://jellyfin.eduuh.com"/></div>}</Card>;
function Downloads({s}: {s: MediaState}){
  const d = s.downloads;
  if (!d) return <Card id="downloads" title="Downloads"><Empty>{waiting(s.errors, "SABnzbd")}</Empty></Card>;
  const {slots, noofslots, status} = d.queue, rest = noofslots - slots.length, active = d.moving && (slots.find(x => x.status === "Downloading") || slots[0]), filed = [...(s.filedShows || []), ...(s.filedFilms || [])], ids = new Set(filed.map(f => f.id));
  // Failures first, then the newest. One that is filed is still in SABnzbd's history for a moment.
  const order = [...d.done.filter(x => x.status === "Failed" || !ids.has(x.nzo_id || "")).map(x => ({id:x.nzo_id || x.name, name:release(x.name), full:x.name, at:x.completed, bytes:x.bytes, bad:x.status === "Failed", note:x.fail_message, href:undefined as string | undefined})),
    ...filed.map(f => ({...f, bad:false, note:""}))].sort((a, b) => +b.bad - +a.bad || b.at - a.at), gone = ["Sonarr's history", "Radarr's history"].filter(n => s.errors[n]);
  return <Card id="downloads" title="Downloads" note={noofslots > 1 && noofslots} stale={s.errors.SABnzbd}><div className="items">
      <Long items={slots} first={4} noun="in the queue">{x => <Row key={x.nzo_id || x.filename} icon="down" color={x === active ? "#5aa5f5" : "#9aa1ab"} name={release(x.filename)} title={x.filename} working={x === active} pct={+x.percentage || 0} sub={x === active ? `${pace(d.queue)} · ${left(x.timeleft)} left` : [status === "Paused" ? "Paused" : "Waiting its turn", +x.percentage > 0 && `${Math.round(+x.percentage)}% done`].filter(Boolean).join(" · ")}/>}</Long>
      {!slots.length && <Row icon="check" color="#3ecf6e" name="Nothing is downloading"/>}</div>
    {rest > 0 && <p className="sub">{rest} more in the queue</p>}
    {d.unpacking.length > 0 && <><h3 className="next">Being unpacked</h3><div className="items">{d.unpacking.map(x => <Row key={x.nzo_id || x.name} icon="box" working name={release(x.name)} title={x.name} sub={`${x.status} · ${big(x.bytes)}`}/>)}</div></>}
    {order.length > 0 && <><h3 className="next">Finished</h3><div className="items"><Long items={order} first={5} noun="downloads">{x => <Row key={x.id} icon={x.bad ? "alert" : "check"} color={x.bad ? "#ff8a8a" : "#3ecf6e"} bad={x.bad} name={x.name} title={x.full} href={x.href} sub={[`${x.bad ? "Failed" : "Done"} ${ago(x.at)}`, big(x.bytes), x.note].filter(Boolean).join(" · ")}/>}</Long></div></>}
    {gone.length > 0 && <p className="sub">No answer from {gone.join(" or ")}, so finished downloads may be missing.</p>}</Card>;
}
const YouTube = () => <Card title="YouTube"><div className="items"><Row icon="down" name="Save a video with MeTube" sub="Paste a link, pick a quality, press Add. Choose MP4 for editors that dislike WebM" href="https://metube.eduuh.com"/></div>
  <p className="sub where">Saved on station's 2TB hard drive, owned by <b>dush</b>: <code>/srv/k8s-bulk/metube-metube-videos</code></p></Card>;

// ---------- posters ----------
const Film = ({f, soon}: {f: Film; soon?: boolean}) => <a className="film" href={f.url} target="_blank" rel="noreferrer" title={f.title}><Poster img={f.img}/>{soon && <span className="when">{f.when}</span>}<span className="n">{f.name}</span><span className="sub">{f.sub}{!soon && <span className="clause">{f.when}</span>}</span></a>;
const Wall = ({title, list, soon, none, wait, stale}: {title: string; list: Film[] | null; soon?: boolean; none: string; wait: string; stale?: Flag}) => { const first = useWide() ? 14 : 12; return <Card title={title} stale={stale}>{!list ? <Empty>{wait}</Empty> : list.length ? <div className="wall">{list.slice(0, first).map(f => <Film key={f.id} f={f} soon={soon}/>)}</div> : <Empty>{none}</Empty>}</Card>; };

// ---------- room ----------
function Space({s}: {s: MediaState}){
  const m = s.media;
  if (!m) return <Card title="Room left for media"><Empty>{waiting(s.errors, "Media traffic")}</Empty></Card>;
  const max = niceMax(Math.max(1e6, ...[...m.out, ...m.got].map(p => p[1]))), stale = s.errors["Media traffic"];
  return <><div className="half"><Card title="Room left for media" stale={stale}><div className="gauges">{m.pools.map(p => <Gauge key={p.name} name={p.name} value={`${big(p.cap - p.used)} free`} pct={100 * p.used / p.cap} bad={p.used / p.cap > FULL_POOL} sub={p.used / p.cap < .005 ? "Nothing on it yet" : `${Math.round(100 * p.used / p.cap)}% of ${big(p.cap)} used`}/>)}</div>{lacks(m).length > 0 && <p className="sub foot">No figures for {lacks(m).join(", ")}.</p>}</Card>
    <div><Card title="Downloaded" class="view" stale={stale}>{m.stats ? <Stats items={[[big(m.stats.day), "Today"], [big(m.stats.week), "This week"], [big(m.stats.month), "This month"]]}/> : <Empty>{waiting(s.errors, "SABnzbd")}</Empty>}</Card>
      <Card title="Jellyfin" class="view" stale={stale}><Stats items={[[m.sent == null ? "–" : big(m.sent), "Streamed in 24 hours"], [m.cpu == null ? "–" : m.cpu.toFixed(2), "CPU cores now"]]}/></Card></div></div>
    <Card title="Traffic in Mbps, last 24 hours" stale={stale}><LineChart id="flow" cls="roomy" from={now() - DAY} max={max} text={mbps} tick={v => +(v / 1e6).toFixed(1)} label="Streaming and download traffic over the last 24 hours"
      lines={[{name:"Streaming", color:"#9887ef", pts:m.out, now:m.out.at(-1)?.[1]}, {name:"Downloading", color:"#d28e05", pts:m.got, now:m.got.at(-1)?.[1]}]}/></Card></>;
}

function App(){
  const s = useData(media), soon = s.shows || s.films ? coming(s) : null, gap = s.errors.Sonarr || s.errors.Radarr, partly = !s.shows || !s.films, few = useWide() && !((soon?.length ?? 0) > 3);   // few leave room for another card beside them
  return <><Top s={s}/><Views views={[
    {id:"now", name:"Now", bad:failures(s).length > 0, cls:"now", body:<><Watching s={s}/><Downloads s={s}/>{!few && <YouTube/>}</>},
    {id:"new", name:"New", body:<Wall title="Recently added" list={s.recent} none="Nothing added yet" wait={waiting(s.errors, "Recently added")} stale={s.recent && s.errors["Recently added"]}/>},
    {id:"soon", name:"Coming", cls:few ? "half few" : "", body:<><Wall title="Next 30 days" soon list={(gap || partly) && !soon?.length ? null : soon} none="Nothing due in the next 30 days" wait={waiting(s.errors, "Sonarr", "Radarr")} stale={soon?.length && gap}/>{few && <YouTube/>}</>},
    {id:"space", name:"Space", bad:s.media?.pools.some(p => p.used / p.cap > FULL_POOL) && "warn", body:<Space s={s}/>}]}/></>;
}
export function Media(){ return <PageRoot page={media} css={css}><App/></PageRoot>; }
