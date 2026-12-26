// Components with no knowledge of the homelab. They take props and draw; site.css and activity.css style them.
import {html, useState} from "./preact.js";

// From Lucide 0.468.0 (ISC), so every icon has the same grid and line.
const ICON = {
  alert:'<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  backup:'<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 12a9 3 0 0 0 5 2.69"/><path d="M21 9.3V5"/><path d="M3 5v14a9 3 0 0 0 6.47 2.88"/><path d="M12 12v4h4"/><path d="M13 20a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5c-1.33 0-2.54.54-3.41 1.41L12 16"/>',
  db:'<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
  camera:'<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  box:'<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/><path d="m7.5 4.27 9 5.15"/>',
  film:'<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  search:'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  down:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  code:'<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>',
  ship:'<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  git:'<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  web:'<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  back:'<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h2"/><path d="M20 8v11a2 2 0 0 1-2 2h-2"/><path d="m9 15 3-3 3 3"/><path d="M12 12v9"/>',
  chip:'<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  drive:'<line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/>',
  copy:'<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  cog:'<line x1="10" x2="14" y1="2" y2="2"/><line x1="12" x2="15" y1="14" y2="11"/><circle cx="12" cy="14" r="8"/>',
  spark:'<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
  wrench:'<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  cycle:'<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  hand:'<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
  next:'<path d="m9 18 6-6-6-6"/>',
  check:'<path d="M20 6 9 17l-5-5"/>'
};
const raw = s => ({__html:s});
export const Icon = ({name, ...rest}) => html`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" ...${rest} dangerouslySetInnerHTML=${raw(ICON[name])}/>`;

export const Card = ({title, note, bad, stale, class:cls = "", children}) => html`<section class="card ${cls} ${stale ? "stale" : ""}">
  <h2>${title}${note && html` <span class="note ${bad ? "bad" : "sub"}">${note}</span>`}</h2>${children}</section>`;
export const Empty = ({children}) => html`<p class="empty">${children}</p>`;
export const Meter = ({pct}) => html`<div class="bar"><i style="width:${Math.max(0, Math.min(100, pct))}%"/></div>`;
// An icon on a tint of its own colour. With a label it says what the colour means.
export const Glyph = ({icon, color, label}) => html`<span class="glyph" style="--c:${color}" role=${label && "img"} aria-label=${label}><${Icon} name=${icon}/></span>`;

// Work under way: a turning ring, or one filled to pct. An estimate is dashed and paler, and carries a "~".
export function Ring({icon, color, pct, guess}){
  const turning = pct == null, p = Math.max(1, Math.min(100, pct)), about = guess ? "about " : "";
  const dash = turning ? "22 78" : guess ? "2.8 1.2 ".repeat(Math.max(1, Math.round(p / 4))) + "0 100" : `${p} 100`;
  return html`<svg class="ring" style="--c:${color}" viewBox="0 0 88 88" role=${turning ? null : "img"} aria-hidden=${turning ? "true" : null} aria-label=${turning ? null : `${about}${Math.round(pct)} percent`}>
    <circle cx="44" cy="44" r="38"/><g class=${turning ? "spin" : ""}><circle class=${guess ? "guess" : "v"} cx="44" cy="44" r="38" pathLength="100" stroke-dasharray=${dash} transform="rotate(-90 44 44)"/></g>
    <${Icon} name=${icon} x="32" y=${turning ? 32 : 16} width="24" height="24"/>${!turning && html`<text x="44" y="60">${guess ? "~" : ""}${Math.round(pct)}%</text>`}</svg>`;
}

// One of several views. An item with bad set carries a red mark, so trouble shows while its view is closed.
export const Tabs = ({items, value, onPick, label}) => html`<div class="tabs" role="group" aria-label=${label}>${items.map(i => html`
  <button type="button" key=${i.id} aria-pressed=${i.id === value} onClick=${() => onPick(i.id)}>${i.name}${i.bad && html`<i role="img" aria-label="needs a look"/>`}</button>`)}</div>`;

// Switches that filter what is below them. None picked means everything.
export const Chips = ({items, picked, onPick, label}) => html`<div class="chips" role="group" aria-label=${label}>${items.map(i => html`
  <button type="button" key=${i.name} data-kind=${i.name} aria-pressed=${picked.includes(i.name)} onClick=${() => onPick(picked.includes(i.name) ? picked.filter(n => n !== i.name) : [...picked, i.name])}><i class="mark ${i.mark}" style="--c:${i.color}"/>${i.label || i.name}${i.count != null && html`<b class="num">${i.count}</b>`}</button>`)}</div>`;

// The first few of a long list, and a button for the rest.
export function Long({items, first, noun, children:draw}){
  const [all, setAll] = useState(false);
  return html`${(all ? items : items.slice(0, first)).map(draw)}
    ${items.length > first && html`<button type="button" class="btn wide" onClick=${() => setAll(!all)}>${all ? "Show fewer" : `Show all ${items.length} ${noun}`}</button>`}`;
}
// Something is wrong, in a line that opens where it is explained.
export const Alert = ({text, onOpen}) => html`<button type="button" class="alert" onClick=${onOpen}><${Icon} name="alert"/><span>${text}</span><${Icon} name="next"/></button>`;
export const More = ({title, open, children}) => html`<details open=${open}><summary>${title}<${Icon} name="next"/></summary>${children}</details>`;
export const TimeAxis = ({from, len = DAY}) => html`<div class="axis" dangerouslySetInnerHTML=${raw(dayAxis(from, len))}/>`;
export const Raw = ({as = "g", code, ...rest}) => html`<${as} ...${rest} dangerouslySetInnerHTML=${raw(code)}/>`;
