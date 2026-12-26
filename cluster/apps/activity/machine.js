// The panel for one machine, on Activity and Health. A link to #<node name> opens it.
"use strict";
{
document.body.insertAdjacentHTML("beforeend", '<dialog id="machine" aria-labelledby="machine-n"></dialog>');
const box = $("#machine"), STEP = 300, GRAPHS = {}, last = {};
const CHIPS = {coretemp:"Processor", k10temp:"Processor", nvme:"SSD", amdgpu:"Graphics"}, TINT = {Processor:"#338ced", SSD:"#e76624", Graphics:"#00a888"};
const gb = b => `${(b / 2**30).toFixed(b < 10 * 2**30 ? 1 : 0)} GB`;   // memory is sold in powers of two
const range = async (q, end) => (await getJSON(`/api/prom/query_range?query=${encodeURIComponent(q)}&start=${end - DAY}&end=${end}&step=${STEP}`)).data.result.map(s => ({m:s.metric, pts:s.values.map(([t,v]) => [t,+v])}));

async function load(name){
  const [info] = await prom(`kube_node_info{node="${name}"}`);
  if (!info) throw new Error("this machine is not in the cluster");
  const at = `instance="${info.metric.internal_ip}:9100"`, on = `node="${name}"`, end = Math.floor(now() / STEP) * STEP;
  const TEMP = `max by (chip_name)(node_hwmon_temp_celsius{${at}} * on(instance, chip) group_left(chip_name) node_hwmon_chip_names{chip_name=~"${Object.keys(CHIPS).join("|")}"})`;
  const NET = `${at},device=~"en.*|eth.*"`, value = async q => { const [r] = await prom(q); return r ? +r.value[1] : null; };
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
  const b = dmi[0]?.metric || {}, vm = b.system_vendor === "QEMU", chip = m => CHIPS[m.chip_name];
  const top = rs => rs.map(r => ({ns:r.metric.namespace, v:+r.value[1]})).sort((a,b) => b.v - a.v);
  return {name, info:info.metric, end, vm, ready:ready === 1, cores, mhz, total, avail, free, boot, load1, pods, cap, speed, battery, power, cpuTop:top(cpuTop), ramTop:top(ramTop),
    model:vm ? "Virtual machine on station" : /^[A-Z]/.test(b.product_family) && !/default/i.test(b.product_family) ? `${b.system_vendor.replace("LENOVO", "Lenovo")} ${b.product_family}` : [b.system_vendor, b.product_name].filter(Boolean).join(" "),
    threads:threads.map(r => ({n:+r.metric.cpu, v:Math.max(0, +r.value[1])})).sort((a,b) => a.n - b.n), temps:temps.map(r => ({name:chip(r.metric), v:+r.value[1]})),
    disks:size.map(r => ({path:r.metric.mountpoint, cap:+r.value[1], used:+r.value[1] - +(left.find(l => l.metric.mountpoint === r.metric.mountpoint)?.value[1] ?? NaN)})),
    graphs:{cpu:[{name:"CPU", color:"#338ced", pts:cpu[0]?.pts || []}], ram:[{name:"Memory", color:"#338ced", pts:ram[0]?.pts || []}],
      heat:heat.map(s => ({name:chip(s.m), color:TINT[chip(s.m)], pts:s.pts})), net:[{name:"In", color:"#338ced", pts:got[0]?.pts || []}, {name:"Out", color:"#e24d8b", pts:sent[0]?.pts || []}]}};
}

const UNIT = {cpu:v => `${Math.round(v)}%`, ram:v => `${Math.round(v)}%`, heat:v => `${Math.round(v)}°C`, net:mbps};
function plot(id, lines, end){
  const svg = box.querySelector(`[data-plot="${id}"]`); if (!svg) return;
  const W = svg.clientWidth, H = 120, t0 = end - DAY, max = id === "net" ? niceMax(Math.max(1e6, ...lines.flatMap(l => l.pts.map(p => p[1])))) : 100;
  const X = t => (t - t0) / DAY * W, Y = v => H - 3 - v / max * (H - 8);
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); GRAPHS[id] = {lines, t0};
  svg.innerHTML = [0, max/2, max].map(v => `<line class="g" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`).join("") + lines.map(l => area(l.pts, X, Y, l.color, id === "heat" ? 0 : .2)).join("") +
    [max/2, max].map(v => `<text x="2" y="${Y(v) + (v === max ? 14 : -4)}">${UNIT[id](v)}</text>`).join("") + `<line class="cross" y1="0" y2="${H}" stroke="#9aa0a9" visibility="hidden"/>`;
}
const graph = (id, title, d) => `<div><h3>${title}</h3>${d.graphs[id].length > 1 ? `<div class="keys">${d.graphs[id].map(l => `<span><i class="key" style="background:${l.color}"></i>${l.name}<b class="num">${l.pts.length ? UNIT[id](l.pts.at(-1)[1]) : "–"}</b></span>`).join("")}</div>` : ""}
  <svg class="plotbox small" data-plot="${id}" role="img" aria-label="${title}"></svg><div class="axis">${dayAxis(d.end - DAY)}</div></div>`;
const bars = (title, list, text) => `<div><h3>${title}</h3>${list.map(t => `<div class="fresh"><div class="row"><span class="n">${esc(t.ns)}</span><span class="num">${text(t.v)}</span></div><div class="bar"><i style="width:${100 * t.v / list[0].v}%"></i></div></div>`).join("") || `<p class="empty">No data</p>`}</div>`;

function draw(name, d, failed){
  const top = box.scrollTop;
  let html = `<div class="in"><div class="head"><div><h2 id="machine-n">${esc(machine(name))}</h2><div>${d ? `${d.model ? `${esc(d.model)} · ` : ""}${d.ready ? '<span class="good">Ready</span>' : '<span class="bad">Not ready</span>'}` : "&nbsp;"}</div></div>
    <div class="act"><button class="btn" type="button" data-shut>Close</button></div></div>`;
  if (!d) html += `<p class="empty">${failed ? `Could not load the details (${esc(failed)})` : "Loading details…"}</p>`;
  else {
    if (failed) html += `<p class="bad">Showing the last figures received (${esc(failed)})</p>`;
    const used = d.total - d.avail, cache = d.avail - d.free, busy = d.threads.reduce((a,t) => a + t.v, 0) / d.threads.length;
    const chips = d.vm ? `${d.threads.length} virtual CPUs` : `${d.cores ? `${d.cores} cores, ` : ""}${d.threads.length} threads`;
    const parts = [["Used by apps", used, "#338ced"], ["File cache, freed when needed", cache, "#1b4f86"], ["Free", d.free, "#626a76"]];
    html += `<div class="stats ${d.temps.length ? "four" : ""}">${[[d.threads.length ? `${Math.round(busy)}%` : "–", `CPU, ${chips}`], [d.total ? gb(used) : "–", d.total ? `memory used of ${gb(d.total)}` : "memory"],
        // A virtual machine has no sensors.
        ...(d.temps.length ? [[`${Math.round(Math.max(...d.temps.map(t => t.v)))}°C`, `${d.temps.reduce((a,b) => a.v > b.v ? a : b).name}, hottest part`]] : []), [d.boot ? since(d.boot) : "–", "since it started"]]
        .map(([v,k]) => `<div><b>${v}</b><span class="sub">${k}</span></div>`).join("")}</div>
      <h3>Load on each ${d.vm ? "virtual CPU" : "thread"}${d.threads.length ? ` <span class="sub">busiest ${Math.round(Math.max(...d.threads.map(t => t.v)))}%</span>` : ""}</h3><div class="threads">${d.threads.map(t => `<div data-tip="${d.vm ? "CPU" : "Thread"} ${t.n + 1}: ${Math.round(t.v)}% busy"><i style="height:${Math.max(2, t.v)}%"></i></div>`).join("")}</div>
      ${d.total ? `<h3>Memory</h3><div class="split">${parts.map(([k,v,c]) => `<i style="flex:${v};background:${c}" data-tip="${k}: ${gb(v)}"></i>`).join("")}</div><div class="keys blocks">${parts.map(([k,v,c]) => `<span><i class="key" style="background:${c}"></i>${k}<b class="num">${gb(v)}</b></span>`).join("")}</div>` : ""}
      <div class="pair" style="margin-top:22px">${graph("cpu", "CPU, last 24 hours", d)}${graph("ram", "Memory, last 24 hours", d)}${d.graphs.heat.length ? graph("heat", "Temperature, last 24 hours", d) : ""}${graph("net", "Network, last 24 hours", d)}</div>
      <div class="pair">${bars("Using the most CPU here", d.cpuTop, v => `${v.toFixed(2)} cores`)}${bars("Using the most memory here", d.ramTop, v => v >= 2**30 ? gb(v) : `${Math.round(v / 2**20)} MB`)}</div>
      <h3>Disks</h3><div class="pair">${d.disks.map(v => `<div><div class="row"><span>${v.path === "/var" ? "System and apps" : esc(v.path.split("/").at(-1))}</span><span class="num">${big(v.used)} of ${big(v.cap)}</span></div><div class="bar"><i style="width:${100 * v.used / v.cap}%${100 * v.used / v.cap >= FULL ? ";background:var(--red)" : ""}"></i></div></div>`).join("")}</div>`;
    const facts = [["Address", d.info.internal_ip], ["Pods", d.cap ? `${d.pods} of at most ${d.cap}` : d.pods]];
    if (d.mhz) facts.push(["Top speed", `${(d.mhz / 1e9).toFixed(1)} GHz`]);
    if (d.load1 != null) facts.push(["Tasks wanting CPU", `${d.load1.toFixed(1)} on average, last minute`]);
    if (d.speed > 0) facts.push(["Network port", `${d.speed * 8 / 1e9} Gbps`]);
    if (d.battery != null) facts.push(["Battery", `${d.battery}%, ${d.power ? "plugged in" : "running on battery"}`]);
    facts.push(["System", `${d.info.os_image}, Linux ${d.info.kernel_version}`], ["Kubernetes", d.info.kubelet_version]);
    html += `<h3>More</h3><dl class="specs">${facts.map(([k,v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
  }
  box.innerHTML = html + "</div>"; box.scrollTop = top;
  if (d) for (const id of Object.keys(d.graphs)) plot(id, d.graphs[id], d.end);
}

let shown = "", timer = 0;
async function refresh(name){
  let failed; clearTimeout(timer);
  if (!document.hidden) try { last[name] = await load(name); } catch (e){ failed = e.message; }
  if (shown !== name) return;
  hideTip(); draw(name, last[name], failed); box.querySelector("[data-shut]").focus({preventScroll:true});
  timer = setTimeout(refresh, 30000, name);
}
function fromUrl(){
  const name = decodeURIComponent(location.hash.slice(1)), ok = /^[a-z0-9.-]+$/.test(name);   // it goes into the queries
  if (name === shown) return;
  shown = ok ? name : ""; clearTimeout(timer);
  if (!ok) return box.close();
  draw(name, last[name]); if (!box.open) box.showModal(); box.scrollTop = 0; refresh(name);
}
addEventListener("hashchange", fromUrl);
addEventListener("resize", () => { const d = last[shown]; if (d) for (const id of Object.keys(d.graphs)) plot(id, d.graphs[id], d.end); });
box.addEventListener("click", e => { if (e.target === box || e.target.closest("[data-shut]")) box.close(); });
// On a phone the panel is a sheet, which a finger can pull down and away.
let pull = null;
box.addEventListener("touchstart", e => { const t = e.touches[0]; pull = innerWidth <= 860 && box.scrollTop <= 0 && e.touches.length === 1 ? {x:t.clientX, y:t.clientY, d:0} : null; }, {passive:true});
box.addEventListener("touchmove", e => {
  if (!pull) return;
  const dx = Math.abs(e.touches[0].clientX - pull.x), dy = e.touches[0].clientY - pull.y;
  if (!pull.d && (dy < 0 || dx > dy)) return void (dx + Math.abs(dy) > 8 && (pull = null));
  pull.d = Math.max(0, dy); box.style.translate = `0 ${pull.d}px`;
}, {passive:true});
for (const ev of ["touchend", "touchcancel"]) box.addEventListener(ev, () => { box.style.translate = ""; if (ev === "touchend" && pull?.d > 90) box.close(); pull = null; });
box.addEventListener("close", () => { shown = ""; clearTimeout(timer); hideTip(); if (location.hash) history.replaceState(null, "", location.pathname + location.search); });
box.addEventListener("pointermove", e => {
  const svg = e.target.closest("[data-plot]"), g = svg && GRAPHS[svg.dataset.plot]; if (!g) return;
  const r = svg.getBoundingClientRect(), t = Math.round((g.t0 + (e.clientX - r.left) / r.width * DAY) / STEP) * STEP, x = (t - g.t0) / DAY * r.width, c = svg.querySelector(".cross");
  c.setAttribute("x1", x); c.setAttribute("x2", x); c.setAttribute("visibility", "visible");
  showTip(`<span class="sub">${clock(t)}</span>` + g.lines.map(l => { const v = l.pts.find(p => p[0] === t)?.[1];
    return `<div><span class="key" style="background:${l.color}"></span><b class="num">${v == null ? "no data" : UNIT[svg.dataset.plot](v)}</b> <span class="sub">${l.name}</span></div>`; }).join(""), e.clientX, e.clientY);
});
box.addEventListener("pointerout", e => { const svg = e.target.closest("[data-plot]"); if (svg && !svg.contains(e.relatedTarget)){ hideTip(); svg.querySelector(".cross")?.setAttribute("visibility", "hidden"); } });
fromUrl();
}
