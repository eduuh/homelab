// The panel for one machine, on Activity and Health. A link to #<node name> opens it.
import {useEffect, useRef, useState, type PointerEvent} from "react";
import {api} from "./store";
import {useWidth} from "./hooks";
import {DAY, FULL, area, big, clock, dayAxis, dropHash, getJSON, hideTip, machine, mbps, niceMax, now, prom, sheet, showTip, since, type Point} from "./site";

const STEP = 300;
const CHIPS: Record<string, string> = {coretemp:"Processor", k10temp:"Processor", nvme:"SSD", amdgpu:"Graphics"}, TINT: Record<string, string> = {Processor:"#338ced", SSD:"#e76624", Graphics:"#00a888"};
const gb = (b: number) => `${(b / 2**30).toFixed(b < 10 * 2**30 ? 1 : 0)} GB`;   // memory is sold in powers of two
interface Series { metric: Record<string, string>; values: [number, string][] }
const range = async (q: string, end: number) => ((await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end - DAY}&end=${end}&step=${STEP}`)).data.result as Series[]).map(s => ({m:s.metric, pts:s.values.map(([t,v]): Point => [t,+v])}));

type GraphId = "cpu" | "ram" | "heat" | "net";
interface Line { name: string; color: string; pts: Point[] }
interface Top { ns: string; v: number }
interface Details {
  name: string; info: Record<string, string>; end: number; vm: boolean; ready: boolean; model: string;
  cores: number | null; mhz: number | null; total: number | null; avail: number | null; free: number | null; boot: number | null; load1: number | null;
  pods: number | null; cap: number | null; speed: number | null; battery: number | null; power: number | null; cpuTop: Top[]; ramTop: Top[];
  threads: {n: number; v: number}[]; temps: {name: string; v: number}[]; disks: {path: string; cap: number; used: number}[]; graphs: Record<GraphId, Line[]>;
}

async function load(name: string): Promise<Details>{
  const [info] = await prom(`kube_node_info{node="${name}"}`);
  if (!info) throw new Error("this machine is not in the cluster");
  const at = `instance="${info.metric.internal_ip}:9100"`, on = `node="${name}"`, end = Math.floor(now() / STEP) * STEP;
  const TEMP = `max by (chip_name)(node_hwmon_temp_celsius{${at}} * on(instance, chip) group_left(chip_name) node_hwmon_chip_names{chip_name=~"${Object.keys(CHIPS).join("|")}"})`;
  const NET = `${at},device=~"en.*|eth.*"`, value = async (q: string) => { const [r] = await prom(q); return r ? +r.value[1] : null; };
  const [threads, cores, mhz, dmi, ready, total, avail, free, boot, load1, temps, size, left, pods, cap, speed, battery, power, cpuTop, ramTop, cpu, ram, heat, got, sent] = await Promise.all([
    prom(`100 * sum by (cpu)(rate(node_cpu_seconds_total{mode!~"idle|iowait",${at}}[5m]))`), value(`count(count by (package, core)(node_cpu_core_throttles_total{${at}}))`),
    value(`max(node_cpu_scaling_frequency_max_hertz{${at}})`), prom(`node_dmi_info{${at}}`), value(`max(kube_node_status_condition{condition="Ready",status="true",${on}})`),
    value(`node_memory_MemTotal_bytes{${at}}`), value(`node_memory_MemAvailable_bytes{${at}}`), value(`node_memory_MemFree_bytes{${at}}`),
    value(`node_boot_time_seconds{${at}}`), value(`node_load1{${at}}`), prom(TEMP),
    prom(`max by (mountpoint)(node_filesystem_size_bytes{${at},mountpoint=~"/var|/var/mnt/.*"})`), prom(`max by (mountpoint)(node_filesystem_avail_bytes{${at},mountpoint=~"/var|/var/mnt/.*"})`),
    value(`count(kube_pod_info{${on}})`), value(`max(kube_node_status_capacity{${on},resource="pods"})`), value(`max(node_network_speed_bytes{${NET}})`),
    value(`max(node_power_supply_capacity{${at}})`), value(`max(node_power_supply_online{${at}})`),
    prom(`topk(5, sum by (namespace)(rate(container_cpu_usage_seconds_total{container!="",${on}}[5m])))`), prom(`topk(5, sum by (namespace)(container_memory_working_set_bytes{container!="",${on}}))`),
    range(`100 * avg(sum by (cpu)(rate(node_cpu_seconds_total{mode!~"idle|iowait",${at}}[5m])))`, end), range(`100 * (1 - max(node_memory_MemAvailable_bytes{${at}}) / max(node_memory_MemTotal_bytes{${at}}))`, end),
    range(TEMP, end), range(`sum(rate(node_network_receive_bytes_total{${NET}}[5m])) * 8`, end), range(`sum(rate(node_network_transmit_bytes_total{${NET}}[5m])) * 8`, end)
  ]);
  const b = dmi[0]?.metric || {}, vm = b.system_vendor === "QEMU", chip = (m: Record<string, string>) => CHIPS[m.chip_name];
  const top = (rs: typeof cpuTop) => rs.map(r => ({ns:r.metric.namespace, v:+r.value[1]})).sort((a,b) => b.v - a.v);
  return {name, info:info.metric, end, vm, ready:ready === 1, cores, mhz, total, avail, free, boot, load1, pods, cap, speed, battery, power, cpuTop:top(cpuTop), ramTop:top(ramTop),
    model:vm ? "Virtual machine on station" : /^[A-Z]/.test(b.product_family) && !/default/i.test(b.product_family) ? `${b.system_vendor.replace("LENOVO", "Lenovo")} ${b.product_family}` : [b.system_vendor, b.product_name].filter(Boolean).join(" "),
    threads:threads.map(r => ({n:+r.metric.cpu, v:Math.max(0, +r.value[1])})).sort((a,b) => a.n - b.n), temps:temps.map(r => ({name:chip(r.metric), v:+r.value[1]})),
    disks:size.map(r => ({path:r.metric.mountpoint, cap:+r.value[1], used:+r.value[1] - +(left.find(l => l.metric.mountpoint === r.metric.mountpoint)?.value[1] ?? NaN)})),
    graphs:{cpu:[{name:"CPU", color:"#338ced", pts:cpu[0]?.pts || []}], ram:[{name:"Memory", color:"#338ced", pts:ram[0]?.pts || []}],
      heat:heat.map(s => ({name:chip(s.m), color:TINT[chip(s.m)], pts:s.pts})), net:[{name:"In", color:"#338ced", pts:got[0]?.pts || []}, {name:"Out", color:"#e24d8b", pts:sent[0]?.pts || []}]}};
}
const {useMachineDetailsQuery} = api.injectEndpoints({endpoints:b => ({machineDetails:b.query<Details, string>({
  queryFn:async name => { try { return {data:await load(name)}; } catch (e){ return {error:(e as Error).message}; } }})})});

const UNIT: Record<GraphId, (v: number) => string> = {cpu:v => `${Math.round(v)}%`, ram:v => `${Math.round(v)}%`, heat:v => `${Math.round(v)}°C`, net:mbps};
function Plot({id, title, lines, end}: {id: GraphId; title: string; lines: Line[]; end: number}){
  const [ref, W] = useWidth<SVGSVGElement>(), H = 120, t0 = end - DAY, max = id === "net" ? niceMax(Math.max(1e6, ...lines.flatMap(l => l.pts.map(p => p[1])))) : 100;
  const X = (t: number) => (t - t0) / DAY * W, Y = (v: number) => H - 3 - v / max * (H - 8);
  const code = [0, max/2, max].map(v => `<line class="g" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`).join("") + lines.map(l => area(l.pts, X, Y, l.color, id === "heat" ? 0 : .2)).join("") +
    [max/2, max].map(v => `<text x="2" y="${Y(v) + (v === max ? 14 : -4)}">${UNIT[id](v)}</text>`).join("") + `<line class="cross" y1="0" y2="${H}" stroke="#9aa0a9" visibility="hidden"/>`;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const svg = e.currentTarget, r = svg.getBoundingClientRect(), t = Math.round((t0 + (e.clientX - r.left) / r.width * DAY) / STEP) * STEP, x = (t - t0) / DAY * r.width, c = svg.querySelector(".cross")!;
    c.setAttribute("x1", String(x)); c.setAttribute("x2", String(x)); c.setAttribute("visibility", "visible");
    showTip(`<span class="sub">${clock(t)}</span>` + lines.map(l => { const v = l.pts.find(p => p[0] === t)?.[1];
      return `<div><span class="key" style="background:${l.color}"></span><b class="num">${v == null ? "no data" : UNIT[id](v)}</b> <span class="sub">${l.name}</span></div>`; }).join(""), e.clientX, e.clientY);
  };
  const leave = (e: PointerEvent<SVGSVGElement>) => { hideTip(); e.currentTarget.querySelector(".cross")?.setAttribute("visibility", "hidden"); };
  return <svg ref={ref} className="plotbox small" data-plot={id} role="img" aria-label={title} viewBox={`0 0 ${W} ${H}`} onPointerMove={move} onPointerLeave={leave} dangerouslySetInnerHTML={{__html:code}}/>;
}
const Graph = ({id, title, d}: {id: GraphId; title: string; d: Details}) => <div><h3>{title}</h3>{d.graphs[id].length > 1 && <div className="keys">{d.graphs[id].map(l => <span key={l.name}><i className="key" style={{background:l.color}}></i>{l.name}<b className="num">{l.pts.length ? UNIT[id](l.pts.at(-1)![1]) : "–"}</b></span>)}</div>}
  <Plot id={id} title={title} lines={d.graphs[id]} end={d.end}/><div className="axis" dangerouslySetInnerHTML={{__html:dayAxis(d.end - DAY)}}/></div>;
const Bars = ({title, list, text}: {title: string; list: Top[]; text: (v: number) => string}) => <div><h3>{title}</h3>{list.length ? list.map(t => <div className="fresh" key={t.ns}><div className="row"><span className="n">{t.ns}</span><span className="num">{text(t.v)}</span></div><div className="bar"><i style={{width:`${100 * t.v / list[0].v}%`}}></i></div></div>) : <p className="empty">No data</p>}</div>;

function Figures({d}: {d: Details}){
  const total = d.total ?? 0, free = d.free ?? 0, used = total - (d.avail ?? 0), cache = (d.avail ?? 0) - free, busy = d.threads.reduce((a,t) => a + t.v, 0) / d.threads.length;
  const chips = d.vm ? `${d.threads.length} virtual CPUs` : `${d.cores ? `${d.cores} cores, ` : ""}${d.threads.length} threads`;
  const parts: [string, number, string][] = [["Used by apps", used, "#338ced"], ["File cache, freed when needed", cache, "#1b4f86"], ["Free", free, "#626a76"]];
  const stats = [[d.threads.length ? `${Math.round(busy)}%` : "–", `CPU, ${chips}`], [d.total ? gb(used) : "–", d.total ? `memory used of ${gb(d.total)}` : "memory"],
    // A virtual machine has no sensors.
    ...(d.temps.length ? [[`${Math.round(Math.max(...d.temps.map(t => t.v)))}°C`, `${d.temps.reduce((a,b) => a.v > b.v ? a : b).name}, hottest part`]] : []), [d.boot ? since(d.boot) : "–", "since it started"]];
  const facts: [string, string | number | null][] = [["Address", d.info.internal_ip], ["Pods", d.cap ? `${d.pods} of at most ${d.cap}` : d.pods]];
  if (d.mhz) facts.push(["Top speed", `${(d.mhz / 1e9).toFixed(1)} GHz`]);
  if (d.load1 != null) facts.push(["Tasks wanting CPU", `${d.load1.toFixed(1)} on average, last minute`]);
  if (d.speed != null && d.speed > 0) facts.push(["Network port", `${d.speed * 8 / 1e9} Gbps`]);
  if (d.battery != null) facts.push(["Battery", `${d.battery}%, ${d.power ? "plugged in" : "running on battery"}`]);
  facts.push(["System", `${d.info.os_image}, Linux ${d.info.kernel_version}`], ["Kubernetes", d.info.kubelet_version]);
  return <><div className={`stats ${d.temps.length ? "four" : ""}`}>{stats.map(([v,k]) => <div key={k}><b>{v}</b><span className="sub">{k}</span></div>)}</div>
    <h3>Load on each {d.vm ? "virtual CPU" : "thread"}{d.threads.length > 0 && <> <span className="sub">busiest {Math.round(Math.max(...d.threads.map(t => t.v)))}%</span></>}</h3><div className="threads">{d.threads.map(t => <div key={t.n} data-tip={`${d.vm ? "CPU" : "Thread"} ${t.n + 1}: ${Math.round(t.v)}% busy`}><i style={{height:`${Math.max(2, t.v)}%`}}></i></div>)}</div>
    {d.total ? <><h3>Memory</h3><div className="split">{parts.map(([k,v,c]) => <i key={k} style={{flex:`${v}`, background:c}} data-tip={`${k}: ${gb(v)}`}></i>)}</div><div className="keys blocks">{parts.map(([k,v,c]) => <span key={k}><i className="key" style={{background:c}}></i>{k}<b className="num">{gb(v)}</b></span>)}</div></> : ""}
    <div className="pair" style={{marginTop:22}}><Graph id="cpu" title="CPU, last 24 hours" d={d}/><Graph id="ram" title="Memory, last 24 hours" d={d}/>{d.graphs.heat.length > 0 && <Graph id="heat" title="Temperature, last 24 hours" d={d}/>}<Graph id="net" title="Network, last 24 hours" d={d}/></div>
    <div className="pair"><Bars title="Using the most CPU here" list={d.cpuTop} text={v => `${v.toFixed(2)} cores`}/><Bars title="Using the most memory here" list={d.ramTop} text={v => v >= 2**30 ? gb(v) : `${Math.round(v / 2**20)} MB`}/></div>
    <h3>Disks</h3><div className="pair">{d.disks.map(v => <div key={v.path}><div className="row"><span>{v.path === "/var" ? "System and apps" : v.path.split("/").at(-1)}</span><span className="num">{big(v.used)} of {big(v.cap)}</span></div><div className="bar"><i style={{width:`${100 * v.used / v.cap}%`, background:100 * v.used / v.cap >= FULL ? "var(--red)" : undefined}}></i></div></div>)}</div>
    <h3>More</h3><dl className="specs">{facts.map(([k,v]) => [<dt key={k}>{k}</dt>, <dd key={`${k}:`}>{v}</dd>])}</dl></>;
}

const fromUrl = () => { const name = decodeURIComponent(location.hash.slice(1)); return /^[a-z0-9.-]+$/.test(name) ? name : ""; };   // it goes into the queries
export function MachinePanel(){
  const box = useRef<HTMLDialogElement>(null), [shown, setShown] = useState(fromUrl);
  const {currentData:d, error} = useMachineDetailsQuery(shown, {skip:!shown, pollingInterval:30000, skipPollingIfUnfocused:true});
  const failed = typeof error === "string" ? error : error?.message;
  useEffect(() => { const on = () => setShown(fromUrl()); addEventListener("hashchange", on); sheet(box.current!); return () => removeEventListener("hashchange", on); }, []);
  useEffect(() => { const el = box.current!; if (!shown) return el.close(); if (!el.open) el.showModal(); el.scrollTop = 0; }, [shown]);
  useEffect(hideTip, [d, failed]);
  return <dialog id="machine" className="sheet" aria-labelledby="machine-n" ref={box} onClose={() => { setShown(""); hideTip(); dropHash(); }}>{shown && <div className="in"><div className="head"><div><h2 id="machine-n">{machine(shown)}</h2><div>{d ? <>{d.model ? `${d.model} · ` : ""}{d.ready ? <span className="good">Ready</span> : <span className="bad">Not ready</span>}</> : "\u00a0"}</div></div>
    <div className="act"><button className="btn" type="button" data-shut="">Close</button></div></div>
    {!d ? <p className="empty">{failed ? `Could not load the details (${failed})` : "Loading details…"}</p> : <>{failed && <p className="bad">Showing the last figures received ({failed})</p>}<Figures d={d}/></>}</div>}</dialog>;
}
