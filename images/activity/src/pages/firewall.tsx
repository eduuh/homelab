// The Firewall page: what the internet line is doing, and who is on the network.
import {type PointerEvent, useState} from "react";
import {type Data, page, source} from "../store";
import {PageRoot, useData} from "../page";
import {useWide, useWidth, waiting} from "../hooks";
import {DAY, type Point, ago, big, clock, getJSON, keep, machine, mbps, niceMax, now, prom} from "../site";
import {Card, Chips, Dots, Empty, Glyph, Icon, LineChart, Long, Raw, Stats, keys} from "../ui";
import {Hero, Strip, Views} from "../hero";
import css from "../firewall.css?inline";

// ---------- loading ----------
// One local day: t is its start, all what came down the line, films the part of it that SABnzbd fetched.
interface Day { t: number; all?: number; films: number }
interface Internet { down: Point[]; up: Point[]; day: number; week: number | null; month: number | null; sent: number | null; days: Day[] }
// The firewall's own counters, so this covers every device at home, not just the lab.
const wan = (dir: string) => `opnsense_interfaces_${dir}_bytes_total{interface="WAN"}`;
const sum = async (m: string, w: string) => { const x = await prom(`sum(increase(${m}[${w}]))`); return x[0] ? +x[0].value[1] : null; };
// The weeks behind the figures: up to 30 days of samples, so read less often.
const loadMonth = keep(300000, async () => {
  // Each bar is one local day, read at the midnight that ends it; the last one is today so far.
  const mid = new Date(); mid.setHours(24,0,0,0); const last = +mid / 1000;
  const daily = async (m: string): Promise<Record<number, number>> => Object.fromEntries(((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(`sum(increase(${m}[1d]))`)}&start=${last - 29*DAY}&end=${last}&step=${DAY}`)).data.result[0]?.values || []).map(([t,v]: [number, string]) => [t,+v]));
  const SAB = 'container_network_receive_bytes_total{namespace="media",pod=~"sabnzbd-.*",interface="eth0"}';
  const [week, month, all, films] = await Promise.all([sum(wan("received"), "7d"), sum(wan("received"), "30d"), daily(wan("received")), daily(SAB)]);
  return {week, month, days:Array.from({length:30}, (_, i): Day => { const t = last - (29 - i) * DAY, v: number | undefined = all[t]; return {t:t - DAY, all:v, films:Math.min(films[t] || 0, v || 0)}; })};
});
async function loadInternet(): Promise<Internet>{
  const end = Math.floor(now()/300)*300, range = async (q: string) => ((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end-DAY}&end=${end}&step=300`)).data.result[0]?.values || []).map(([t,v]: [number, string]): Point => [t,+v]);
  const [down, up, day, sent, past] = await Promise.all([
    range(`sum(rate(${wan("received")}[5m])) * 8`), range(`sum(rate(${wan("transmitted")}[5m])) * 8`),
    sum(wan("received"), "24h"), sum(wan("transmitted"), "24h"), loadMonth()
  ]);
  if (day == null) throw new Error("the firewall is not reporting");
  return {down, up, day, sent, ...past};
}

// What the line can carry, measured every hour. The figures above are only what is being used.
interface Speed { failed: boolean; down: number | null; up: number | null; ping: number | null; at: number; server?: string }
async function loadSpeedtest(): Promise<Speed>{
  const {data:d} = await getJSON("/api/speedtest");
  if (!d) throw new Error("no speed test yet");
  return {failed:d.failed, down:d.download, up:d.upload, ping:d.ping, at:Date.parse(d.created_at) / 1000, server:d.server_name};
}

// The firewall's address table, without the firewall itself and the ISP's side. Prometheus
// keeps 30 days, so a device away for longer than that comes back as new.
const ARP = 'opnsense_arp_table_entries{permanent="false",interface_description!="WAN"}', NEW = 7 * DAY;
interface Device { mac: string; ip: string; net: string; last: number; first: number; name?: string; maker?: string; on: boolean }
const loadPast = keep(300000, () => Promise.all([
  prom(`min by (mac)(min_over_time(timestamp(${ARP})[30d:30m]))`),
  prom(`max by (mac,ip,interface_description)(max_over_time(timestamp(${ARP})[30d:30m]))`),
  prom("max by (mac,name,maker)(max_over_time(opnsense_device_name_updated_seconds[30d]))")]));
async function loadDevices(): Promise<Device[]>{
  const [[first, last, named], live] = await Promise.all([loadPast(), prom(ARP)]);
  if (!last.length) throw new Error("the firewall is not reporting devices");
  const since = Object.fromEntries(first.map(r => [r.metric.mac, +r.value[1]])), on = new Set(live.map(r => r.metric.mac)), by: Record<string, Device> = {};
  const names: Record<string, Record<string, string> | undefined> = Object.fromEntries(named.sort((a, b) => +a.value[1] - +b.value[1]).map(r => [r.metric.mac, r.metric]));   // the latest name wins
  // One row per device, with the address it had most recently. The history is read in
  // steps of 30 minutes, so a device that has just joined is only in the live list.
  for (const {metric:m, value} of [...last, ...live.map(r => ({...r, value:[0, now()]}))]) if (!((by[m.mac]?.last ?? -Infinity) >= +value[1])) by[m.mac] = {mac:m.mac, ip:m.ip, net:m.interface_description, last:+value[1], first:since[m.mac] ?? now(), name:names[m.mac]?.name, maker:names[m.mac]?.maker, on:on.has(m.mac)};
  return Object.values(by).sort((a, b) => b.first - a.first);
}

export const firewall = page(["internet", "devices"], {
  internet: source("firewall-internet", "Internet use", loadInternet, 60000),
  speedtest: source("firewall-speedtest", "Speed test", loadSpeedtest, 300000),
  devices: source("firewall-devices", "Devices", loadDevices, 60000),
});
export type FirewallState = Data<typeof firewall["sources"]>;

// ---------- internet ----------
const FILMS = "#d28e05", REST = "#338ced", date = (t: number) => new Date(t*1000).toLocaleDateString("en-GB", {day:"numeric", month:"short"});
// One bar a day. Sliding over them puts that day's figures in the legend.
function Days({days}: {days: Day[]}){
  const [ref, W] = useWidth(), [at, setAt] = useState<number | null>(null), H = 200, max = niceMax(Math.max(1e9, ...days.map(d => d.all || 0))), slot = W / days.length, w = Math.min(24, slot - 3), Y = (v: number) => H - v / max * (H - 8);
  const move = (e: PointerEvent) => { const b = ref.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(29, Math.floor((e.clientX - b.left) / b.width * 30)))); }, d = days[at ?? 29];
  const block = (x: number, lo: number, hi: number, color: string, top: boolean) => { const h = Y(lo) - Y(hi), r = top ? Math.min(4, h, w/2) : 0;
    return h < .5 ? "" : `<path fill="${color}" d="M${x},${Y(lo)}V${Y(hi) + r}q0,${-r} ${r},${-r}h${w - 2*r}q${r},0 ${r},${r}V${Y(lo)}Z"/>`; };
  const code = () => [0, max/2, max].map(v => `<line class="g" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`).join("") + days.map((d, i) => {
    if (d.all == null) return "";
    const x = i * slot + (slot - w) / 2, gap = d.films > max / 80 ? 2 * max / (H - 8) : 0;   // 2 px between the two parts
    return `<g${at != null && i !== at ? ' opacity=".4"' : ""}>${block(x, 0, d.films, FILMS, d.all - d.films < gap) + block(x, d.films + gap, d.all, REST, true)}</g>`;
  }).join("") + [max/2, max].map(v => `<text x="-7" y="${Y(v) + 5}" text-anchor="end">${+(v / 1e9).toFixed(1)}</text>`).join("");
  const value = (v: number) => d.all == null ? "–" : big(v), one = (color: string, name: string, v: number) => <div key={name}><span className="sub"><i className="sw" style={{background:color}}/>{name}</span><b className="fig">{value(v)}</b></div>;
  return <div className="cpu roomy"><div className="tl"><div className="legend"><h3>{at == null || at === 29 ? "Today so far" : date(d.t)}</h3>
      <div className="values">{one(REST, "Everything else", (d.all || 0) - d.films)}{one(FILMS, "Films, shows", d.films)}</div></div>
    <div className="plot" ref={ref}><svg id="days" className="plotbox tall" viewBox={`0 0 ${W || 1} ${H}`} {...keys({label:"Data downloaded each day over the last 30 days", at, last:29, set:setAt, said:`${date(d.t)}: ${d.all == null ? "no data" : `${big(d.all)}, ${big(d.films)} of it films and shows`}`})} onPointerDown={move} onPointerMove={move} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)}>{W > 0 && <Raw code={code()}/>}</svg></div></div>
    <div className="tl"><div className="axis">{[0, 7, 14, 21, 29].map(i => <span key={i} style={{left:`${i === 29 ? 100 : i ? (i + .5) / 30 * 100 : 0}%`}}>{i === 29 ? "Today" : date(days[i].t)}</span>)}</div></div></div>;
}
function Speedtest({s}: {s: FirewallState}){
  const t = s.speedtest, speed = (v: number | null) => v == null ? "–" : mbps(v * 1e6);
  return <Card title="Speed test" stale={t && s.errors["Speed test"]}>{!t ? <Empty>{waiting(s.errors, "Speed test")}</Empty> : <>
    <Stats items={[[speed(t.down), "Download"], [speed(t.up), "Upload"], [t.ping == null ? "–" : `${Math.round(t.ping)} ms`, "Ping"]]}/>
    <p className="sub foot">{t.failed ? <><span className="bad">The last test failed</span>, </> : "Measured "}{ago(t.at)}{t.server && ` against ${t.server}`}. <a href="https://speedtest.eduuh.com" target="_blank" rel="noreferrer">All tests</a></p></>}</Card>;
}
function Internet({s}: {s: FirewallState}){
  const n = s.internet;
  if (!n) return <><Speedtest s={s}/><Card title="Internet"><Empty>{waiting(s.errors, "Internet use")}</Empty></Card></>;
  const max = niceMax(Math.max(1e6, ...[...n.down, ...n.up].map(p => p[1])));
  return <><Speedtest s={s}/><Card title="Traffic in Mbps, last 24 hours" stale={s.errors["Internet use"]}><LineChart id="wan-c" cls="roomy" from={now() - DAY} max={max} text={mbps} tick={v => +(v / 1e6).toFixed(1)} label="Internet traffic over the last 24 hours"
      lines={[{name:"Download", color:"#338ced", pts:n.down, now:n.down.at(-1)?.[1]}, {name:"Upload", color:"#e24d8b", pts:n.up, now:n.up.at(-1)?.[1]}]}/><p className="sub foot">In 24 hours: {big(n.day)} down{n.sent != null && `, ${big(n.sent)} up`}.</p></Card>
    <Card title="Downloaded each day, in GB" stale={s.errors["Internet use"]}><Days days={n.days}/></Card></>;
}

// ---------- devices ----------
// Phones and laptops make up an address per network; the second digit gives it away.
const made = (mac: string) => /^.[26ae]/i.test(mac), isNew = (d: Device) => now() - d.first < NEW;
const shortMaker = (m: string) => m.replace(/\(.*?\)/g, " ").replace(/[,.]? *\b(co|ltd|inc|llc|corporate|corporation|corp|technologies|technology|electronics|limited|gmbh|trading|international|intl)\b\.?/gi, "").replace(/[ ,.]+$/, "").replace(/\s+/g, " ").trim();
const nice = (m: string) => m.length > 4 && m === m.toUpperCase() ? m.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : m;
const called = (d: Device) => d.name ? machine(d.name) : (d.maker ? `${nice(shortMaker(d.maker))} device` : made(d.mac) ? "Phone or laptop" : "Unknown device");
const look = (d: Device) => { const name = d.name || ""; return /iphone|android|galaxy|pixel|phone|s2\d/i.test(name) ? "phone" : /laptop|thinkpad|portable|macbook/i.test(name) ? "laptop" : /tv|chromecast|roku/i.test(name) ? "tv" : d.net === "IOT" ? "wifi" : !d.name && !d.maker && made(d.mac) ? "phone" : /minipc|desktop|station|firewall|proxmox|server|nas/i.test(called(d)) ? "server" : "chip"; };
function Device({d}: {d: Device}){
  const [open, setOpen] = useState(false);
  return <div className="device"><button type="button" className="item opens" aria-expanded={open} onClick={() => setOpen(!open)}><Glyph icon={look(d)} color={d.on ? "#3ecf6e" : "#8a929d"} label={d.on ? "On the network now" : "Away"}/>
      <span className="txt"><span className="n">{called(d)}{isNew(d) && <> <em className="tag">New</em></>}</span><span className="sub"><Dots parts={[d.on ? <span className="good">Here now</span> : `Last seen ${ago(d.last)}`, d.ip]}/></span></span><Icon name="next" class="ic go"/></button>
    {open && <dl className="specs"><dt>First seen</dt><dd>{ago(d.first)}</dd><dt>Network</dt><dd>{d.net}</dd><dt>Maker</dt><dd>{d.maker || (made(d.mac) ? "Hidden by a private address" : "Unknown")}</dd><dt>MAC address</dt><dd className="num">{d.mac}</dd></dl>}</div>;
}
const SHOW: Record<string, (d: Device) => boolean> = {"Here now":d => d.on, New:isNew};
function Devices({s}: {s: FirewallState}){
  const [q, setQ] = useState(""), [picked, setPicked] = useState<string[]>([]), wide = useWide(), all = s.devices;
  if (!all) return <Card title="Devices"><Empty>{waiting(s.errors, "Devices")}</Empty></Card>;
  const nets = [...new Set(all.map(d => d.net))].sort(), nice: Record<string, string> = {IOT:"IoT"}, is = (d: Device, p: string) => SHOW[p] ? SHOW[p](d) : d.net === p, text = q.trim().toLowerCase();
  const list = all.filter(d => picked.every(p => is(d, p)) && [called(d), d.name, d.ip, d.mac, d.maker, d.net].some(t => t?.toLowerCase().includes(text))).sort((a, b) => +isNew(b) - +isNew(a) || +b.on - +a.on || b.last - a.last || called(a).localeCompare(called(b)));
  // One network at a time, as a device is on only one.
  const pick = (p: string[]) => { const got = p.find(x => !picked.includes(x)); setPicked(got && !SHOW[got] ? p.filter(x => SHOW[x] || x === got) : p); };
  return <Card title="Devices" note="seen in 30 days" stale={s.errors.Devices}>
    <Chips label="Show only these devices" picked={picked} onPick={pick} items={[...Object.keys(SHOW), ...nets].map(name => ({name, label:nice[name], count:all.filter(d => is(d, name)).length}))}/>
    <input className="find" type="search" placeholder="Name, address or maker" aria-label="Search devices" value={q} onChange={e => setQ(e.target.value)}/>
    <div className="devices"><Long items={list} first={wide ? 12 : 8} noun="devices">{d => <Device key={d.mac} d={d}/>}</Long></div>{!list.length && <Empty>No device matches</Empty>}
    <p className="sub foot">A phone with a private Wi-Fi address counts as a new device each time that address changes.</p></Card>;
}

// ---------- page ----------
function Top({s}: {s: FirewallState}){
  const n = s.internet, d = !s.errors.Devices && s.devices, bad = s.errors["Internet use"], down = n?.down.at(-1), old = n && (!down || now() - down[0] > 900), here = d && d.filter(x => x.on).length, fresh = d && d.filter(isNew).length;
  const live = n && !bad && !old, why = [live ? `${mbps(n.up.at(-1)?.[1] || 0)} up` : n && bad && down ? `${mbps(down[1])} down at ${clock(down[0])}` : "", d ? `${here} ${here === 1 ? "device" : "devices"} here` : "", fresh ? `${fresh} new ${fresh === 1 ? "address" : "addresses"} this week` : ""].filter(Boolean).join(" · ") || (bad ? "The firewall figures did not answer" : "");
  return <Hero page="Firewall" from="Internet use" cls={!n || bad || old ? "lost" : "quiet"} title={bad ? "Unknown" : !n ? "Loading…" : old ? "No figures" : mbps(down![1])} unit={live && "down"} why={why} short={live && d ? `${mbps(n.up.at(-1)?.[1] || 0)} up · ${here} ${here === 1 ? "device" : "devices"}` : null}>
    {n && <Strip items={[["Down today", n.days.at(-1)!.all == null ? "–" : big(n.days.at(-1)!.all!), bad], ["7 days", n.week == null ? "–" : big(n.week), bad], ["30 days", n.month == null ? "–" : big(n.month), bad]]}/>}</Hero>;
}
const App = () => { const s = useData(firewall);
  return <><Top s={s}/><Views views={[{id:"internet", name:"Internet", body:<Internet s={s}/>}, {id:"devices", name:"Devices", body:<Devices s={s}/>}]}/></>; };
export function Firewall(){ return <PageRoot page={firewall} css={css}><App/></PageRoot>; }
