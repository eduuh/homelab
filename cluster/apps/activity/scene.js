// The top of the Activity page: how busy it is, and the machines. A list on a phone, a desk on a wide screen;
// it is the same markup, arranged by activity.css.
import {html, useRef, useLayoutEffect, useEffect} from "./preact.js";
import {showView, useAll, useStore, useWide} from "./store.js";
import {BUSY, VERY_BUSY, headline, mood, running, stuck, trouble} from "./sources.js";
import {Alert, Icon, Raw} from "./ui.js";

const CALM = "#5aa5f5", HOT = "#f5b041";   // a machine's lights say how it is doing, not which one it is
// Drawn to stand on y=150. Ten segments light up with CPU use, one per 10%.
const segs = (x, y, dx, dy, w, h) => Array.from({length:10}, (_, i) => `<rect class="seg" x="${x + i*dx}" y="${y + i*dy}" width="${w}" height="${h}" rx="1.500"/>`).join("");
const fan = y => `<circle cx="93" cy="${y}" r="21" fill="#0f1828" stroke="#54678a" stroke-width="2"/><g class="fan"><circle cx="93" cy="${y}" r="18" fill="none"/>${[0,72,144,216,288].map(a => `<path transform="rotate(${a} 93 ${y})" d="M93 ${y}C86 ${y-6} 86 ${y-15} 95 ${y-17}C101 ${y-12} 98 ${y-5} 93 ${y}Z" fill="#7f95b8"/>`).join("")}</g><circle cx="93" cy="${y}" r="4" fill="#c5d2e4"/>`;
const SHAPES = {
  mini:`<rect x="38" y="144" width="18" height="6" rx="2" fill="#0c1220"/><rect x="144" y="144" width="18" height="6" rx="2" fill="#0c1220"/>
    <rect x="22" y="84" width="156" height="62" rx="10" fill="#c4cfdd"/><path d="M22 96V94a10 10 0 0 1 10-10H168a10 10 0 0 1 10 10v2Z" fill="#e8eef5"/>
    <rect x="34" y="106" width="98" height="26" rx="5" fill="#26334a"/>${segs(41, 112, 8.6, 0, 6, 14)}
    <circle cx="156" cy="119" r="10" fill="#aab8ca"/><circle class="led" cx="156" cy="119" r="4"/>`,
  tower:`<rect x="60" y="145" width="16" height="5" fill="#0c1220"/><rect x="126" y="145" width="16" height="5" fill="#0c1220"/>
    <rect x="54" y="6" width="94" height="140" rx="7" fill="#33425c"/><rect x="54" y="6" width="94" height="6" rx="3" fill="#63779a"/>
    <rect x="63" y="20" width="60" height="116" rx="5" fill="#1c2840"/>${fan(48)}${fan(103)}
    ${segs(130, 126, 0, -10, 10, 7)}<circle class="led" cx="135" cy="24" r="3.500"/>`,
  laptop:`<rect x="32" y="38" width="136" height="98" rx="7" fill="#15181f" stroke="#59667b" stroke-width="2"/><rect x="40" y="46" width="120" height="78" rx="2" fill="#26334a"/>
    <path class="hist" opacity=".45"/>${segs(46, 106, 11, 0, 8, 12)}
    <circle cx="154" cy="130" r="2.500" fill="#ff4b4b"/><path d="M16 138H184l-5 9a6 6 0 0 1-5 3H26a6 6 0 0 1-5-3Z" fill="#2c323d"/><path d="M16 136H184v4H16Z" fill="#6a788e"/><path d="M82 140h36l-3 4H85Z" fill="#15181f"/>`,
  cloud:`<path d="M100 84v52" stroke="#0c1422" stroke-width="4"/>
    <path d="M62 96a28 28 0 0 1-3-55.800A40 40 0 0 1 135 34a31 31 0 0 1 2 62Z" fill="#eaf1f9"/><path d="M62 96a28 28 0 0 1-27-21c30 9 92 8 131-6a31 31 0 0 1-29 27Z" fill="#c3d3e6"/>
    <path d="M100 42v32m-13-12 13 13 13-13" fill="none" stroke="#257de0" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`,
  drive:`<rect x="56" y="38" width="88" height="112" rx="8" fill="#b9c4d2"/><rect x="56" y="38" width="88" height="5" rx="2.500" fill="#e8eef5"/>
    <g class="plat"><circle cx="100" cy="84" r="34" fill="#e8eef5"/><circle cx="100" cy="84" r="25" fill="none" stroke="#c0ccda" stroke-width="1.500"/><path d="M100 84 122 60A32 32 0 0 1 131 75Z" fill="#fff"/></g>
    <circle cx="100" cy="84" r="9" fill="#5d6b7e"/><path d="M132 132 108 98" stroke="#46536a" stroke-width="6" stroke-linecap="round"/><circle cx="132" cy="132" r="8" fill="#46536a"/><circle class="led" cx="68" cy="138" r="3.500"/>`
};
// Cut close for a phone's list; on the desk they need the room above to stand on one line.
const CLOSE = {mini:"18 80 164 74", tower:"50 2 102 150", laptop:"12 32 176 122"};
const HILLS = '<path d="M0 70C170 20 330 80 520 50S860 20 1000 56 1140 60 1200 44V190H0Z" fill="var(--hill)"/><path d="M0 116C260 100 520 122 780 110S1100 104 1200 112V190H0Z" fill="#111c30"/>';
const shape = n => /thinkpad|laptop/.test(n) ? "laptop" : /minipc/.test(n) ? "mini" : "tower";
const Drawing = ({name, close, ...rest}) => html`<${Raw} as="svg" viewBox=${close && CLOSE[name] || "0 0 200 152"} code=${SHAPES[name]} ...${rest}/>`;
const Caption = ({name, value, text, warn}) => html`<div class="cap"><b>${name}</b><i>${value}</i><span class=${warn ? "warn" : ""}>${text}</span></div>`;

// Opens the panel in machine.js.
function Machine({node:n}){
  const ref = useRef(), wide = useWide(), history = useStore(s => s.cpu?.[n.ip]), v = n.cpu ?? 0, text = n.cpu == null ? "–" : `${Math.round(v)}%`, warn = stuck(n) || v >= VERY_BUSY, color = warn ? HOT : CALM;
  // The drawing is set once and then only touched up, so the lights fade and the fans keep turning.
  useLayoutEffect(() => {
    const el = ref.current, lit = v > 0 ? Math.max(1, Math.round(v / 10)) : 0, speed = `${v >= BUSY ? .6 : v >= 25 ? 2 : 6}s`;
    el.querySelectorAll(".seg").forEach((s, k) => { s.style.fill = k < lit ? color : ""; });
    for (const f of el.querySelectorAll(".fan")) if (f.style.animationDuration !== speed) f.style.animationDuration = speed;
    // The laptop's screen shows its own last 24 hours.
    const hist = el.querySelector(".hist");
    if (hist && history?.length > 1){ const t0 = history[0][0], t1 = history.at(-1)[0]; hist.setAttribute("fill", color);
      hist.setAttribute("d", `M40,102${history.map(([t,c]) => `L${(40 + 120 * (t - t0) / (t1 - t0)).toFixed(1)},${(102 - c * .5).toFixed(1)}`).join("")}L160,102Z`); }
  });
  return html`<a class="machine open" href="#${n.name}" ref=${ref}><${Drawing} name=${shape(n.name)} close=${!wide} role="img" aria-label="${n.name} CPU ${text}"/>
    <${Caption} name=${machine(n.name)} value=${text} text=${mood(n)} warn=${warn}/><div class="load"><i style="width:${v}%;background:${color}"/></div><${Icon} name="next"/></a>`;
}
const End = ({id, on, shape, ...cap}) => html`<div class="end ${on ? "on" : ""}" id=${id}><${Drawing} name=${shape} aria-hidden="true"/><${Caption} ...${cap}/></div>`;

export function Scene(){
  const s = useAll(), p = s.prom, items = running(s), wrong = trouble(s), {cls, title, why} = headline(s, items), brief = s.view !== "now";
  useEffect(() => { document.title = title === "Loading…" ? "Activity" : `${title} · Activity`; }, [title]);
  const down = p?.wan >= 10e6 || items.some(i => i.download), backup = items.find(i => i.backup), last = p?.backups.length && Math.max(...p.backups);
  const pipe = (id, on) => html`<div class="pipe ${on ? "flow" : ""}" id=${id}/>`;
  return html`<section class="scene ${cls} ${brief ? "brief" : ""}">
    <${Raw} as="svg" class="hills" viewBox="0 0 1200 190" preserveAspectRatio="none" aria-hidden="true" code=${HILLS}/>
    <header><h1>${title}</h1><span id="why">${wrong.length > 0 && html`<span class="wrong">${wrong[0][0]}</span>`}<span>${why.split(" · ").map((w, i) => html`${i > 0 && " · "}<span class="clause">${w}</span>`)}</span></span>${wrong.length > 1 && html`<b class="rest">+${wrong.length - 1} more</b>`}<span id="updated">${loaded.Prometheus && `Updated ${clock(loaded.Prometheus)}`}</span>${brief && html`<button type="button" class="back" aria-label="Show what is happening now" onClick=${() => showView("now")}><${Icon} name="next"/></button>`}</header>
    ${wrong.length > 0 && html`<div class="alerts ${brief ? "off" : ""}">${wrong.map(([text, view]) => html`<${Alert} key=${text} text=${text} onOpen=${() => showView(view)}/>`)}</div>`}
    ${p && html`<div class="lab ${s.view === "now" ? "" : "off"}">
      <div class="desk"/><div class="cable"/>
      ${pipe("net-p", down)}${pipe("copy-p", items.some(i => i.rebuild))}${pipe("disk-p", backup)}
      <${End} id="net" shape="cloud" on=${down} name="Internet" value=${p.wan == null ? "–" : mbps(p.wan)} text="coming in"/>
      ${p.nodes.map(n => html`<${Machine} key=${n.name} node=${n}/>`)}
      <${End} id="disk" shape="drive" on=${backup} name=${backup ? "Backing up" : "Last backup"} value=${backup ? `${Math.round(backup.pct)}%` : last ? ago(last) : "None"} text=${backup ? backup.backup : "to the backup disk"}/>
    </div>`}</section>`;
}
