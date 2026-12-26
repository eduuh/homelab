// The Firewall page: what the internet line is doing, and who is on the network.
import {html, render, useState} from "./preact.js";
import {begin, source, useAll, useWide, useWidth, waiting} from "./store.js";
import {Card, Chips, Dots, Empty, Glyph, Icon, LineChart, Long, Raw, Stats, keys} from "./ui.js";
import {Hero, Strip, Views} from "./hero.js";

// ---------- loading ----------
// The firewall's own counters, so this covers every device at home, not just the lab.
const wan = dir => `opnsense_interfaces_${dir}_bytes_total{interface="WAN"}`;
async function loadInternet(){
  const end = Math.floor(now()/300)*300, range = async q => ((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end-DAY}&end=${end}&step=300`)).data.result[0]?.values || []).map(([t,v]) => [t,+v]);
  const sum = async (m, w) => { const x = await prom(`sum(increase(${m}[${w}]))`); return x[0] ? +x[0].value[1] : null; };
  // Each bar is one local day, read at the midnight that ends it; the last one is today so far.
  const mid = new Date(); mid.setHours(24,0,0,0); const last = mid / 1000;
  const daily = async m => Object.fromEntries(((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(`sum(increase(${m}[1d]))`)}&start=${last - 29*DAY}&end=${last}&step=${DAY}`)).data.result[0]?.values || []).map(([t,v]) => [t,+v]));
  const SAB = 'container_network_receive_bytes_total{namespace="media",pod=~"sabnzbd-.*",interface="eth0"}';
  const [down, up, day, week, month, sent, all, films] = await Promise.all([
    range(`sum(rate(${wan("received")}[5m])) * 8`), range(`sum(rate(${wan("transmitted")}[5m])) * 8`),
    sum(wan("received"), "24h"), sum(wan("received"), "7d"), sum(wan("received"), "30d"), sum(wan("transmitted"), "24h"),
    daily(wan("received")), daily(SAB)
  ]);
  if (day == null) throw new Error("the firewall is not reporting");
  return {down, up, day, week, month, sent,
    days:Array.from({length:30}, (_, i) => { const t = last - (29 - i) * DAY, v = all[t]; return {t:t - DAY, all:v, films:Math.min(films[t] || 0, v || 0)}; })};
}

// What the line can carry, measured every hour. The figures above are only what is being used.
async function loadSpeedtest(){
  const {data:d} = await getJSON("/api/speedtest");
  if (!d) throw new Error("no speed test yet");
  return {failed:d.failed, down:d.download, up:d.upload, ping:d.ping, at:Date.parse(d.created_at) / 1000, server:d.server_name};
}

// The firewall's address table, without the firewall itself and the ISP's side. Prometheus
// keeps 30 days, so a device away for longer than that comes back as new.
const ARP = 'opnsense_arp_table_entries{permanent="false",interface_description!="WAN"}', NEW = 7 * DAY;
async function loadDevices(){
  const [first, last, live, named] = await Promise.all([
    prom(`min by (mac)(min_over_time(timestamp(${ARP})[30d:30m]))`),
    prom(`max by (mac,ip,interface_description)(max_over_time(timestamp(${ARP})[30d:30m]))`), prom(ARP),
    prom("max by (mac,name,maker)(max_over_time(opnsense_device_name_updated_seconds[30d]))")]);
  if (!last.length) throw new Error("the firewall is not reporting devices");
  const since = Object.fromEntries(first.map(r => [r.metric.mac, +r.value[1]])), on = new Set(live.map(r => r.metric.mac)), by = {};
  const names = Object.fromEntries(named.sort((a, b) => a.value[1] - b.value[1]).map(r => [r.metric.mac, r.metric]));   // the latest name wins
  // One row per device, with the address it had most recently. The history is read in
  // steps of 30 minutes, so a device that has just joined is only in the live list.
  for (const {metric:m, value} of [...last, ...live.map(r => ({...r, value:[0, now()]}))]) if (!(by[m.mac]?.last >= +value[1])) by[m.mac] = {mac:m.mac, ip:m.ip, net:m.interface_description, last:+value[1], first:since[m.mac] ?? now(), name:names[m.mac]?.name, maker:names[m.mac]?.maker, on:on.has(m.mac)};
  return Object.values(by).sort((a, b) => b.first - a.first);
}

// ---------- internet ----------
const FILMS = "#d28e05", REST = "#338ced", date = t => new Date(t*1000).toLocaleDateString("en-GB", {day:"numeric", month:"short"});
// One bar a day. Sliding over them puts that day's figures in the legend.
function Days({days}){
  const [ref, W] = useWidth(), [at, setAt] = useState(null), H = 200, max = niceMax(Math.max(1e9, ...days.map(d => d.all || 0))), slot = W / days.length, w = Math.min(24, slot - 3), Y = v => H - v / max * (H - 8);
  const move = e => { const b = ref.current.getBoundingClientRect(); setAt(Math.max(0, Math.min(29, Math.floor((e.clientX - b.left) / b.width * 30)))); }, d = days[at ?? 29];
  const block = (x, lo, hi, color, top) => { const h = Y(lo) - Y(hi), r = top ? Math.min(4, h, w/2) : 0;
    return h < .5 ? "" : `<path fill="${color}" d="M${x},${Y(lo)}V${Y(hi) + r}q0,${-r} ${r},${-r}h${w - 2*r}q${r},0 ${r},${r}V${Y(lo)}Z"/>`; };
  const code = () => [0, max/2, max].map(v => `<line class="g" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`).join("") + days.map((d, i) => {
    if (d.all == null) return "";
    const x = i * slot + (slot - w) / 2, gap = d.films > max / 80 ? 2 * max / (H - 8) : 0;   // 2 px between the two parts
    return `<g${at != null && i !== at ? ' opacity=".4"' : ""}>${block(x, 0, d.films, FILMS, d.all - d.films < gap) + block(x, d.films + gap, d.all, REST, true)}</g>`;
  }).join("") + [max/2, max].map(v => `<text x="-7" y="${Y(v) + 5}" text-anchor="end">${+(v / 1e9).toFixed(1)}</text>`).join("");
  const value = v => d.all == null ? "–" : big(v), one = (color, name, v) => html`<div key=${name}><span class="sub"><i class="sw" style="background:${color}"/>${name}</span><b class="fig">${value(v)}</b></div>`;
  return html`<div class="cpu roomy"><div class="tl"><div class="legend"><h3>${at == null || at === 29 ? "Today so far" : date(d.t)}</h3>
      <div class="values">${one(REST, "Everything else", (d.all || 0) - d.films)}${one(FILMS, "Films, shows", d.films)}</div></div>
    <div class="plot" ref=${ref}><svg id="days" class="plotbox tall" viewBox="0 0 ${W || 1} ${H}" ...${keys({label:"Data downloaded each day over the last 30 days", at, last:29, set:setAt, said:`${date(d.t)}: ${d.all == null ? "no data" : `${big(d.all)}, ${big(d.films)} of it films and shows`}`})} onPointerDown=${move} onPointerMove=${move} onPointerLeave=${() => setAt(null)} onPointerCancel=${() => setAt(null)}>${W > 0 && html`<${Raw} code=${code()}/>`}</svg></div></div>
    <div class="tl"><div class="axis">${[0, 7, 14, 21, 29].map(i => html`<span key=${i} style="left:${i === 29 ? 100 : i ? (i + .5) / 30 * 100 : 0}%">${i === 29 ? "Today" : date(days[i].t)}</span>`)}</div></div></div>`;
}
function Speedtest({s}){
  const t = s.speedtest, speed = v => v == null ? "–" : mbps(v * 1e6);
  return html`<${Card} title="Speed test" stale=${t && s.errors["Speed test"]}>${!t ? html`<${Empty}>${waiting(s.errors, "Speed test")}<//>` : html`
    <${Stats} items=${[[speed(t.down), "Download"], [speed(t.up), "Upload"], [t.ping == null ? "–" : `${Math.round(t.ping)} ms`, "Ping"]]}/>
    <p class="sub foot">${t.failed ? html`<span class="bad">The last test failed</span>, ` : "Measured "}${ago(t.at)}${t.server && ` against ${t.server}`}. <a href="https://speedtest.eduuh.com" target="_blank" rel="noreferrer">All tests</a></p>`}<//>`;
}
function Internet({s}){
  const n = s.internet;
  if (!n) return html`<${Speedtest} s=${s}/><${Card} title="Internet"><${Empty}>${waiting(s.errors, "Internet use")}<//><//>`;
  const max = niceMax(Math.max(1e6, ...[...n.down, ...n.up].map(p => p[1])));
  return html`<${Speedtest} s=${s}/><${Card} title="Traffic in Mbps, last 24 hours" stale=${s.errors["Internet use"]}><${LineChart} id="wan-c" cls="roomy" from=${now() - DAY} max=${max} text=${mbps} tick=${v => +(v / 1e6).toFixed(1)} label="Internet traffic over the last 24 hours"
      lines=${[{name:"Download", color:"#338ced", pts:n.down, now:n.down.at(-1)?.[1]}, {name:"Upload", color:"#e24d8b", pts:n.up, now:n.up.at(-1)?.[1]}]}/><p class="sub foot">In 24 hours: ${big(n.day)} down${n.sent != null && `, ${big(n.sent)} up`}.</p><//>
    <${Card} title="Downloaded each day, in GB" stale=${s.errors["Internet use"]}><${Days} days=${n.days}/><//>`;
}

// ---------- devices ----------
// Phones and laptops make up an address per network; the second digit gives it away.
const made = mac => /^.[26ae]/i.test(mac), isNew = d => now() - d.first < NEW;
const shortMaker = m => m.replace(/\(.*?\)/g, " ").replace(/[,.]? *\b(co|ltd|inc|llc|corporate|corporation|corp|technologies|technology|electronics|limited|gmbh|trading|international|intl)\b\.?/gi, "").replace(/[ ,.]+$/, "").replace(/\s+/g, " ").trim();
const nice = m => m.length > 4 && m === m.toUpperCase() ? m.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : m;
const called = d => d.name ? machine(d.name) : (d.maker ? `${nice(shortMaker(d.maker))} device` : made(d.mac) ? "Phone or laptop" : "Unknown device");
const look = d => /iphone|android|galaxy|pixel|phone|s2\d/i.test(d.name) ? "phone" : /laptop|thinkpad|portable|macbook/i.test(d.name) ? "laptop" : /tv|chromecast|roku/i.test(d.name) ? "tv" : d.net === "IOT" ? "wifi" : !d.name && !d.maker && made(d.mac) ? "phone" : /minipc|desktop|station|firewall|proxmox|server|nas/i.test(called(d)) ? "server" : "chip";
function Device({d}){
  const [open, setOpen] = useState(false);
  return html`<div class="device"><button type="button" class="item opens" aria-expanded=${open} onClick=${() => setOpen(!open)}><${Glyph} icon=${look(d)} color=${d.on ? "#3ecf6e" : "#8a929d"} label=${d.on ? "On the network now" : "Away"}/>
      <span class="txt"><span class="n">${called(d)}${isNew(d) && html` <em class="tag">New</em>`}</span><span class="sub"><${Dots} parts=${[d.on ? html`<span class="good">Here now</span>` : `Last seen ${ago(d.last)}`, d.ip]}/></span></span><${Icon} name="next" class="ic go"/></button>
    ${open && html`<dl class="specs"><dt>First seen</dt><dd>${ago(d.first)}</dd><dt>Network</dt><dd>${d.net}</dd><dt>Maker</dt><dd>${d.maker || (made(d.mac) ? "Hidden by a private address" : "Unknown")}</dd><dt>MAC address</dt><dd class="num">${d.mac}</dd></dl>`}</div>`;
}
const SHOW = {"Here now":d => d.on, New:isNew};
function Devices({s}){
  const [q, setQ] = useState(""), [picked, setPicked] = useState([]), wide = useWide(), all = s.devices;
  if (!all) return html`<${Card} title="Devices"><${Empty}>${waiting(s.errors, "Devices")}<//><//>`;
  const nets = [...new Set(all.map(d => d.net))].sort(), nice = {IOT:"IoT"}, is = (d, p) => SHOW[p] ? SHOW[p](d) : d.net === p, text = q.trim().toLowerCase();
  const list = all.filter(d => picked.every(p => is(d, p)) && [called(d), d.name, d.ip, d.mac, d.maker, d.net].some(t => t?.toLowerCase().includes(text))).sort((a, b) => isNew(b) - isNew(a) || b.on - a.on || b.last - a.last || called(a).localeCompare(called(b)));
  // One network at a time, as a device is on only one.
  const pick = p => { const got = p.find(x => !picked.includes(x)); setPicked(got && !SHOW[got] ? p.filter(x => SHOW[x] || x === got) : p); };
  return html`<${Card} title="Devices" note="seen in 30 days" stale=${s.errors.Devices}>
    <${Chips} label="Show only these devices" picked=${picked} onPick=${pick} items=${[...Object.keys(SHOW), ...nets].map(name => ({name, label:nice[name], count:all.filter(d => is(d, name)).length}))}/>
    <input class="find" type="search" placeholder="Name, address or maker" aria-label="Search devices" value=${q} onInput=${e => setQ(e.target.value)}/>
    <div class="devices"><${Long} items=${list} first=${wide ? 12 : 8} noun="devices">${d => html`<${Device} key=${d.mac} d=${d}/>`}<//></div>${!list.length && html`<${Empty}>No device matches<//>`}
    <p class="sub foot">A phone with a private Wi-Fi address counts as a new device each time that address changes.</p><//>`;
}

// ---------- page ----------
function Top({s}){
  const n = s.internet, d = !s.errors.Devices && s.devices, bad = s.errors["Internet use"], down = n?.down.at(-1), old = n && (!down || now() - down[0] > 900), here = d && d.filter(x => x.on).length, fresh = d && d.filter(isNew).length;
  const live = n && !bad && !old, why = [live ? `${mbps(n.up.at(-1)?.[1] || 0)} up` : n && bad && down ? `${mbps(down[1])} down at ${clock(down[0])}` : "", d ? `${here} ${here === 1 ? "device" : "devices"} here` : "", fresh ? `${fresh} new ${fresh === 1 ? "address" : "addresses"} this week` : ""].filter(Boolean).join(" · ") || (bad ? "The firewall figures did not answer" : "");
  return html`<${Hero} page="Firewall" from="Internet use" cls=${!n || bad || old ? "lost" : "quiet"} title=${bad ? "Unknown" : !n ? "Loading…" : old ? "No figures" : mbps(down[1])} unit=${live && "down"} why=${why} short=${live && d ? `${mbps(n.up.at(-1)?.[1] || 0)} up · ${here} ${here === 1 ? "device" : "devices"}` : null}>
    ${n && html`<${Strip} items=${[["Down today", n.days.at(-1).all == null ? "–" : big(n.days.at(-1).all), bad], ["7 days", n.week == null ? "–" : big(n.week), bad], ["30 days", n.month == null ? "–" : big(n.month), bad]]}/>`}<//>`;
}
const App = () => { const s = useAll();
  return html`<${Top} s=${s}/><${Views} views=${[{id:"internet", name:"Internet", body:html`<${Internet} s=${s}/>`}, {id:"devices", name:"Devices", body:html`<${Devices} s=${s}/>`}]}/>`; };
begin(["internet", "devices"], {internet:null, speedtest:null, devices:null});
render(html`<${App}/>`, document.getElementById("page"));

source("Internet use", "internet", loadInternet, 60000);
source("Speed test", "speedtest", loadSpeedtest, 300000);
source("Devices", "devices", loadDevices, 60000);
