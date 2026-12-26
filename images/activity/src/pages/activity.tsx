// The Activity page: its cards, and the sources they are drawn from.
import {Fragment, useState, type CSSProperties, type MouseEvent, type PointerEvent} from "react";
import {DAY, ago, clock, dur, machine, now} from "../site";
import {useTick, useWide, useWidth, waiting} from "../hooks";
import {PageRoot, useData, usePick, useView} from "../page";
import {BY_HAND, KINDS, activity, app, changes, chartState, endOf, jobsSince, kind, lastDeploy, lastDone, outcome, running, sha, type ActivityState, type CachedImage, type Change as Changed, type Group, type Item as Work, type Kind} from "../sources";
import {Card, Chips, Empty, Gauge, Glyph, Icon, LineChart, Long, Meter, More, Row, Stats, TimeAxis, Timeline, type IconName} from "../ui";
import {Views} from "../hero";
import {Scene} from "../scene";
import {DeployNow, Production} from "../deploy";
import {MachinePanel} from "../machine";
import css from "../activity.css?inline";

// ---------- now ----------
// Only work under way gets a ring: a change waiting its turn does not move.
const Item = ({i}: {i: Work}) => <Row icon={i.icon} color={i.bad ? "#ff8a8a" : i.wait ? "#f5b041" : i.idle ? "#3ecf6e" : "#5aa5f5"} name={i.name} title={i.full} sub={[i.right, i.sub].filter(Boolean).join(" · ")} bad={i.bad} working={!i.idle && !i.queued} pct={i.pct} guess={i.guess} href={i.href}/>;
// On a phone the deployments are a tap away, so what went live last is here too.
function Latest(){
  const s = useData(activity), {showView} = useView(), c = lastDeploy(s);
  return c ? <button type="button" className="card latest" onClick={() => showView("changes")}><Glyph icon="ship" color="#3ecf6e"/><span className="txt"><span className="sub">{c.since ? `Last deployed ${ago(c.since)}` : `Live now · merged ${ago(c.at)}`}</span><b>{c.text}</b></span><Icon name="next"/></button> : null;
}
const Running = () => {
  useTick();
  const s = useData(activity), all = running(s), items = all.filter(i => !i.busy && !i.queued);
  const more = (title: string, list: Work[]) => list.length > 0 && <div><h3 className="next">{title}</h3><div className="items">{list.map(i => <Item key={i.id || i.name} i={i}/>)}</div></div>;
  return <Card title="Running now" note={items.length > 1 && items.length}>
    <div className="items">{items.map(i => <Item key={i.id || i.name} i={i}/>)}{!items.length && (s.prom ? <Item i={{name:"Nothing is running", icon:"check", idle:true, sub:lastDone(s.prom)}}/> : <Empty>{waiting(s.errors, "Prometheus")}</Empty>)}</div>
    <div className="more">{more("Waiting to deploy", all.filter(i => i.queued))}{more("Why machines are busy", all.filter(i => i.busy))}</div></Card>;
};
const TopCpu = () => {
  const top = usePick(activity, s => s.prom?.top), wide = useWide();
  return <Card title="Using the most CPU" className="top5">{top?.slice(0, wide ? 8 : 5).map(t => <div className="item" key={t.ns}>
    <div className="row"><span className="n">{app(t.ns)}</span><span className="num">{t.cores.toFixed(t.cores < .1 ? 2 : 1)} cores</span></div><Meter pct={100 * t.cores / top[0].cores}/></div>) || <Empty>Waiting for data</Empty>}</Card>;
};

// ---------- deployments ----------
const LIVE = "Live now";
// A shape as well as a colour for each kind.
const mark = (k: Kind) => ({[BY_HAND]:"square", Fix:"diamond", Upkeep:"small"})[k.name] || "";
type Slot = [number, number];
// One dot per change at the time it was merged; dots that would overlap stack up. A mouse opens a dot's change;
// a finger, or the keyboard, picks the whole column, and the list below shows what is in it.
function Dots({list, from, len, at, onPick}: {list: Changed[]; from: number; len: number; at: number | null; onPick: (slot: Slot | null) => void}){
  const [ref, W] = useWidth(), size = W < 600 ? 14 : 18, slots = Math.max(1, Math.floor(W / size)), cols: Record<string, Changed[]> = {};
  for (const c of [...list].reverse()) (cols[Math.min(slots - 1, Math.floor((c.at - from) / len * slots))] ||= []).push(c);
  const tall = Math.max(1, ...Object.values(cols).map(c => c.length)), step = Math.min(size, 112 / tall), height = Math.max(64, tall * step + 16);
  const time = (s: number) => from + s / slots * len, spot = (s: number) => `${(s + .5) / slots * 100}%`, open = at && Math.floor((at - from) / len * slots);
  // Anywhere on the chart picks the nearest column, as one is thinner than a finger; sliding moves along them.
  const near = (e: {clientX: number}): number | undefined => { const b = ref.current!.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * slots - .5; return Object.keys(cols).map(Number).sort((a,b) => Math.abs(a - x) - Math.abs(b - x))[0]; };
  const pick = (s: number) => onPick([time(s), time(s + 1)]), tap = (e: MouseEvent) => { const s = near(e); if (s === open) onPick(null); else if (s != null) pick(s); };
  const slide = (e: PointerEvent) => { const s = near(e); if (e.pointerType === "touch" && open != null && s != null && s !== open) pick(s); };
  return <div id="dots" ref={ref} style={{height:`${height}px`}} onPointerMove={slide} onClick={e => { if (!(e.target as Element).closest("a, button")) tap(e); }}>
    {W > 0 && Object.entries(cols).map(([s, cs]) => <Fragment key={s}><button type="button" className="col" style={{left:spot(+s), width:`${100 / slots}%`}} aria-pressed={+s === open} aria-label={`${clock(time(+s))} to ${clock(time(+s + 1))}, ${cs.length} ${cs.length === 1 ? "change" : "changes"}`}
        onClick={e => e.detail ? tap(e) : +s === open ? onPick(null) : pick(+s)}/>
      {cs.map((c, n) => <a key={c.sha} className={`dot mark ${c.live ? "live" : ""} ${c.local ? "local" : ""} ${mark(c.kind)}`} href={c.url} target="_blank" rel="noreferrer" tabIndex={-1} aria-hidden="true"
        style={{left:spot(+s), bottom:`${n * step + 5}px`, "--c":c.kind.color} as CSSProperties} data-tip={`${c.title}. ${c.local ? `${BY_HAND}. ` : ""}${c.note}. ${c.local ? "Pushed" : "Merged"} ${clock(c.at)}`}/>)}</Fragment>)}
    {!list.length && <Empty>No changes match the filter</Empty>}</div>;
}
const Change = ({c}: {c: Changed}) => { const old = /ago$/.test(c.note), [icon, color, label] = ({bad:["alert", "#ff5c5c", "Failed"], wait:["git", "#f5b041", "Waiting"]} as Record<string, [IconName, string, string]>)[c.cls] || [c.icon || c.kind.icon, c.kind.color, c.kind.name]; return <a className="dep" href={c.url} target="_blank" rel="noreferrer" title={`${c.local ? "Pushed" : "Merged"} ${clock(c.at)}`}><Glyph icon={icon} color={color} label={label}/>
  <span className="txt"><b>{c.text}</b><span className="sub">{[c.about, c.local && !/by hand/.test(c.note) && BY_HAND].filter(Boolean).map(t => `${t} · `)}{!old && <span className="merged">{c.local ? "Pushed" : "Merged"} {ago(c.at)}</span>}<span className={c.cls}>{c.note}</span></span></span></a>; };
function Changes({s}: {s: ActivityState}){
  const [picked, setPicked] = useState<string[]>([]), [slot, setSlot] = useState<Slot | null>(null), wide = useWide(), all = changes(s), {git} = s.flux!;
  if (!all.length) return <Empty>{waiting(s.errors, "GitHub")}</Empty>;
  // The axis starts at the oldest change loaded when that is under 24 hours ago, so missing data is not shown as quiet.
  const len = Math.max(1, Math.min(DAY, now() - all.at(-1)!.at)), from = now() - len, today = all.filter(c => c.at >= from);
  const shown = (c: Changed) => !picked.length || picked.includes(c.kind.name) || c.live && picked.includes(LIVE);
  const list = (slot ? today.filter(c => c.at >= slot[0] && c.at < slot[1]) : all).filter(shown);
  // A change read back from the store has a copy of its kind, so the two are matched by name.
  const items = [...KINDS.map(k => ({name:k.name, label:k.name === BY_HAND && "By hand", mark:mark(k), color:k.color, count:today.filter(c => c.kind.name === k.name).length})), {name:LIVE, mark:"open"}];
  return <><Chips label="Show only these changes" items={items} picked={picked} onPick={p => { setPicked(p); setSlot(null); }}/>
    <Dots list={today.filter(shown)} from={from} len={len} at={slot && (slot[0] + slot[1]) / 2} onPick={setSlot}/><TimeAxis from={from} len={len}/>
    <div id="deploys">{slot && <div className="row slot"><b>{clock(slot[0])} to {clock(slot[1])}</b><button type="button" className="btn" onClick={() => setSlot(null)}>Clear</button></div>}
      {!all.some(c => c.live) && <p className="sub">Version {sha(git.revision).slice(0, 7) || "unknown"} is live, and is not in this list</p>}
      <Long items={list} first={wide ? 6 : 5} noun="changes">{c => <Change key={c.sha} c={c}/>}</Long></div></>;
}
const Chart = ({c}: {c: Record<string, string>}) => { const [cls, text] = chartState(c);
  return <div className={`chart ${cls}`} data-tip={`${c.name} ${c.version || ""}. ${text}`}><i/><b>{c.name}</b><span className={`sub ${cls === "fail" ? "bad" : ""}`}>{cls ? text : <><span className="num">{c.version}</span><span className="when"><br/>{text}</span></>}</span></div>; };
function Deployments(){
  const s = useData(activity), f = s.flux;
  if (!f) return <Card title="Deployments"><Empty>{waiting(s.errors, "Flux")}</Empty></Card>;
  const ready = f.charts.filter(c => c.ready === "True"), rest = f.charts.filter(c => c.ready !== "True"), failed = rest.filter(c => c.ready === "False").length;
  const sum = failed ? `${failed} failed` : rest.length ? `${rest.length} deploying now` : `All ${f.charts.length} ready`;
  // Charts that are not ready stay outside the fold.
  return <Card title="Deployments" stale={s.errors.Flux}>
    <Changes s={s}/>
    <h3 className="next">Helm charts <span className={failed ? "bad" : "sub"}>{f.charts.length ? sum : "None"}</span></h3>
    <div className="charts">{rest.map(c => <Chart key={c.name} c={c}/>)}</div>
    {ready.length > 0 && <More title="Show versions"><div className="charts">{ready.map(c => <Chart key={c.name} c={c}/>)}</div></More>}</Card>;
}

// ---------- pull requests ----------
function Merged(){
  const m = usePick(activity, s => s.merged), errors = usePick(activity, s => s.errors), most = Math.max(1, ...(m?.repos || []).map(r => r.today + r.yesterday));
  return <Card title="Pull requests merged" className="prs" stale={m && errors["GitHub pull requests"]}>{m ? <><Stats items={[[m.today, "Today"], [m.yesterday, "Yesterday"]]}/>
    <div className="gauges">{m.repos.map(r => <Gauge key={r.name} name={r.name} value={`${r.today} today · ${r.yesterday} yesterday`} pct={100 * (r.today + r.yesterday) / most}/>)}</div>
    <p className="sub foot">In the repos this page's GitHub token can read</p></> : <Empty>{waiting(errors, "GitHub pull requests")}</Empty>}</Card>;
}

// ---------- last 24 hours ----------
const LINES = ["#338ced", "#e24d8b", "#c3cad4"];   // told apart by lightness too, for colour-blind eyes; none of them means good or bad
const CpuChart = ({s, from}: {s: ActivityState; from: number}) => {
  const ran = (at: number) => { const names = jobsSince(s.prom, from).filter(g => g.runs.some(r => r.start <= at + 150 && endOf(r) >= at - 150)).map(g => g.label); return names.length ? `Ran then: ${names.join(", ")}` : ""; };
  return <LineChart id="cpu" title="CPU by machine" from={from} max={100} text={v => `${Math.round(v)}%`} note={ran} label="CPU use per machine over the last 24 hours"
    lines={s.prom!.nodes.map((n, i) => ({name:machine(n.name), color:LINES[i % 3], pts:s.cpu?.[n.ip] || [], now:n.cpu}))}/>;
};
const Job = ({g, from}: {g: Group; from: number}) => { const l = g.runs.at(-1)!, x = (t: number) => (t - from) / DAY * 100;
  return <Timeline icon={kind(g.name)} name={g.label} bad={l.failed} going={l.active} noun="runs"
    last={l.active ? "Running" : <>{l.failed ? "Failed, " : l.end ? <span className="took">{dur(l.end - l.start)} · </span> : "Unknown, "}{ago(l.start)}</>}
    runs={g.runs.map(r => ({id:r.start, from:x(r.start), to:x(endOf(r)), cls:r.failed ? "bad" : r.active ? "going" : "", when:clock(r.start), what:outcome(r), bad:r.failed}))}/>; };
function Day(){
  const s = useData(activity), p = s.prom, from = now() - DAY;
  if (!p) return <Card title="Last 24 hours"><Empty>{waiting(s.errors, "Prometheus")}</Empty></Card>;
  const hidden = p.groups.filter(g => g.routine).map(g => `${g.label} (${g.runs.length} runs)`);
  return <Card title="Last 24 hours" stale={s.errors.Prometheus}><h3>Jobs</h3>{jobsSince(p, from).map(g => <Job key={g.id} g={g} from={from}/>)}<div className="tl"><TimeAxis from={from}/></div>
    {hidden.length > 0 && <p className="sub">Not shown because it runs all day: {hidden.join(", ")}.</p>}
    <CpuChart s={s} from={from}/></Card>;
}

// ---------- image cache ----------
const DISK_BYTES = 100 * 2**30;   // the container's disk, set in network/deploy-image-cache.sh
const size = (b: number) => b >= 1e9 ? `${(b/1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b/1e6)} MB` : "under 1 MB";
// "server" says nothing, its maker does.
const short = (r: string) => { const [name, org] = r.split("/").reverse(); return r.startsWith("factory.talos.dev/") ? "Talos" : /^(server|code|controller)$/.test(name) ? org : name; };
// A tile is an image, or all the small ones together.
interface Tiled { repo: string; bytes: number; used?: boolean; rest?: boolean }
interface Tile { i: Tiled; x: number; y: number; w: number; h: number }
// Squarified treemap: fill the shorter side row by row while tiles get squarer.
function treemap(items: Tiled[], W: number, H: number){
  const out: Tile[] = [], total = items.reduce((a,i) => a + i.bytes, 0), k = W * H / total;
  let x = 0, y = 0, w = W, h = H, row: Tiled[] = [], area = 0;
  const worst = (r: Tiled[], a: number, side: number) => Math.max(...r.map(i => Math.max(side*side*i.bytes*k/(a*a), a*a/(side*side*i.bytes*k))));
  const flush = () => {
    const tall = w >= h, side = tall ? h : w, thick = area / side; let o = 0;
    for (const i of row){ const len = i.bytes * k / thick; out.push(tall ? {i, x, y:y+o, w:thick, h:len} : {i, x:x+o, y, w:len, h:thick}); o += len; }
    if (tall){ x += thick; w -= thick; } else { y += thick; h -= thick; }
    row = []; area = 0;
  };
  for (const i of items){
    const a = i.bytes * k, side = Math.min(w, h);
    if (row.length && worst([...row, i], area + a, side) > worst(row, area, side)) flush();
    row.push(i); area += a;
  }
  if (row.length) flush();
  return out;
}
// Images whose tile would have no room for a name share one.
function named(images: CachedImage[], room: number): Tiled[]{
  const total = images.reduce((a,i) => a + i.bytes, 0), small = images.filter(i => i.bytes / total * room < 8500), rest = {repo:`${small.length} smaller images`, bytes:small.reduce((a,i) => a + i.bytes, 0), rest:true};
  return small.length < 2 ? images : [...images.filter(i => !small.includes(i)), rest];
}
// Only on a wide screen; a phone has no room for names on the tiles and gets the list alone.
function Treemap({images}: {images: CachedImage[]}){
  const [ref, W] = useWidth();
  return <div id="map" aria-hidden="true" ref={ref}>{W > 0 && treemap(named(images, W * 280), W, 280).map(t => { const room = t.w > 60 && t.h > 28;
    return <div key={t.i.repo} className={`tile ${t.i.rest ? "others" : t.i.used ? "" : "off"} ${room ? "" : "bare"}`} style={{left:`${t.x}px`, top:`${t.y}px`, width:`${t.w}px`, height:`${t.h}px`}} data-tip={`${t.i.repo}. ${size(t.i.bytes)}. ${t.i.rest ? "All are in the list below" : t.i.used ? "In use now" : "Not used by a running app"}`}><div>{room && <><b>{short(t.i.repo)}</b>{t.h > 46 && size(t.i.bytes)}</>}</div></div>; })}</div>;
}
const Image = ({i, max}: {i: CachedImage; max: number}) => <div className={`image ${i.used ? "" : "idle-image"}`}><div className="row"><span className="n">{short(i.repo)}</span><span className="num">{size(i.bytes)}</span></div><Meter pct={100 * i.bytes / max}/>
  <div className="sub">{i.repo}{i.used ? "" : " · not in use"}{i.pulls > 0 && <> · <span className="clause">fetched {i.pulls} {i.pulls === 1 ? "time" : "times"} today</span></>}</div></div>;
function Images(){
  const c = usePick(activity, s => s.cache), errors = usePick(activity, s => s.errors), [q, setQ] = useState(""), wide = useWide();
  if (!c) return <Card title="App images on the cache drive"><Empty>{waiting(errors, "Image cache")}</Empty></Card>;
  const pct = Math.min(100, 100 * c.total / DISK_BYTES), used = c.images.filter(i => i.used).length, list = c.images.filter(i => i.repo.toLowerCase().includes(q.trim().toLowerCase()));
  return <Card title="App images on the cache drive" stale={errors["Image cache"]}><div className="cache"><div className="drive"><b className="num">{size(c.total)}</b><Meter pct={pct}/><span className="sub">{c.images.length} images, about {Math.round(pct)}% of the drive</span>
    <div className="facts"><span><i className="sw"/>{used} in use now</span><span><i className="sw off"/>{c.images.length - used} not used by a running app</span>
      {c.missing.length ? <span className="bad">Running but not cached: {c.missing.join(", ")}</span> : <span data-tip="Matched by name, not by version">Every running app has its image cached</span>}</div></div><Treemap images={c.images}/></div>
    <input id="find" className="find" type="search" placeholder="Search images" aria-label="Search images" value={q} onChange={e => setQ(e.target.value)}/>
    <div className="images"><Long items={list} first={wide ? 4 : 8} noun="images">{i => <Image key={i.repo} i={i} max={c.images[0].bytes}/>}</Long></div>{!list.length && <Empty>No image matches</Empty>}</Card>;
}

// ---------- page ----------
function App(){
  const prom = usePick(activity, s => s.prom), flux = usePick(activity, s => s.flux), cache = usePick(activity, s => s.cache);
  const views = [
    {id:"now", name:"Now", cls:"top", body:<><Latest/><Running/><TopCpu/></>},
    {id:"changes", name:"Changes", bad:flux && (flux.git.ready === "False" || flux.charts.some(c => c.ready === "False")), body:<><DeployNow/><Production/><Deployments/><Merged/></>},
    {id:"day", name:"24 hours", bad:jobsSince(prom, now() - DAY).some(g => g.runs.at(-1)!.failed), body:<Day/>},
    {id:"images", name:"Images", bad:(cache?.missing.length ?? 0) > 0, body:<Images/>}];
  return <><Scene/><Views views={views}/></>;
}
export function Activity(){
  return <PageRoot page={activity} css={css}><App/><MachinePanel/></PageRoot>;
}
