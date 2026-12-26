// Components with no knowledge of the homelab. They take props and draw; site.css and page.css style them.
import {Fragment, createElement, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type SVGProps} from "react";
import {Link} from "react-router";
import {DAY, area, clock, dayAxis, sheet, type Point} from "./site";
import {useWidth} from "./hooks";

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
  shut:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  phone:'<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  laptop:'<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
  lock:'<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  bell:'<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  server:'<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  apps:'<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  clock:'<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  router:'<rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6.01 18H6"/><path d="M10.01 18H10"/><path d="M15 10v4"/><path d="M17.84 7.17a4 4 0 0 0-5.66 0"/><path d="M20.66 4.34a8 8 0 0 0-11.31 0"/>',
  out:'<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  tv:'<rect width="20" height="15" x="2" y="7" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/>',
  calendar:'<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
  wifi:'<path d="M12 20h.01"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M5 12.859a10 10 0 0 1 14 0"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/>',
  info:'<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
};
export type IconName = keyof typeof ICON;
// What is only asked whether it is set: an error's text as often as true.
export type Flag = string | number | boolean | null | undefined;
const raw = (s: string) => ({__html:s});
const vars = (color?: string) => ({"--c":color}) as CSSProperties;
export const Icon = ({name, class:cls = "ic", className = cls, ...rest}: {name: IconName; class?: string} & Omit<SVGProps<SVGSVGElement>, "name">) => <svg className={className} viewBox="0 0 24 24" aria-hidden="true" {...rest} dangerouslySetInnerHTML={raw(ICON[name])}/>;

// stale: the last answer is still shown, but the source has stopped answering.
export const Card = ({id, title, note, bad, stale, class:cls = "", className = cls, children}: {id?: string; title?: ReactNode; note?: ReactNode; bad?: Flag; stale?: Flag; class?: string; className?: string; children?: ReactNode}) => <section id={id} className={`card ${className} ${stale ? "stale" : ""}`}>
  <h2>{title}{note && <> <span className={`note ${bad ? "bad" : "sub"}`}>{note}</span></>}{stale && <> <span className="tag old">Old data</span></>}</h2>{children}</section>;
export const Empty = ({children}: {children?: ReactNode}) => <p className="empty">{children}</p>;
export const Meter = ({pct}: {pct: number}) => <div className="bar"><i style={{width:`${Math.max(0, Math.min(100, pct))}%`}}/></div>;
// An icon on a tint of its own colour. With a label it says what the colour means.
export const Glyph = ({icon, color, label}: {icon: IconName; color?: string; label?: string}) => <span className="glyph" style={vars(color)} role={label && "img"} aria-label={label}><Icon name={icon}/></span>;

// Work under way: a turning ring, or one filled to pct. An estimate is dashed and paler, and carries a "~".
export function Ring({icon, color, pct, guess}: {icon: IconName; color?: string; pct?: number | null; guess?: Flag}){
  const turning = pct == null, p = Math.max(1, Math.min(100, pct ?? 0)), about = guess ? "about " : "";
  const dash = turning ? "22 78" : guess ? "2.8 1.2 ".repeat(Math.max(1, Math.round(p / 4))) + "0 100" : `${p} 100`;
  return <svg className="ring" style={vars(color)} viewBox="0 0 88 88" role={turning ? undefined : "img"} aria-hidden={turning ? "true" : undefined} aria-label={turning ? undefined : `${about}${Math.round(pct)} percent`}>
    <circle cx="44" cy="44" r="38"/><g className={turning ? "spin" : ""}><circle className={guess ? "guess" : "v"} cx="44" cy="44" r="38" pathLength="100" strokeDasharray={dash} transform="rotate(-90 44 44)"/></g>
    <Icon name={icon} x="32" y={turning ? 32 : 16} width="24" height="24"/>{!turning && <text x="44" y="60">{guess ? "~" : ""}{Math.round(pct)}%</text>}</svg>;
}
// Parts of a sentence with a dot between them, which never ends a line. Each part stays whole.
export const Dots = ({text, parts = text!.split(" · ")}: {text?: string; parts?: ReactNode[]}) => <span className="say">{parts.filter(Boolean).map((w, i, all) => <Fragment key={i}><span className={`clause ${all.length > 1 ? "whole" : ""}`}>{w}</span> </Fragment>)}</span>;

// One of several views. An item with bad set carries a red mark, amber for "warn", so trouble shows while its view is closed.
export interface TabItem { id: string; name: ReactNode; bad?: Flag }
export const Tabs = ({items, value, onPick, label}: {items: TabItem[]; value: string; onPick: (id: string) => void; label: string}) => <div className="tabs" role="group" aria-label={label}>{items.map(i =>
  <button type="button" key={i.id} aria-pressed={i.id === value} onClick={() => onPick(i.id)}>{i.name}{i.bad && <i className={i.bad === "warn" ? "warn" : ""} role="img" aria-label="needs a look"/>}</button>)}</div>;

// Switches that filter what is below them. None picked means everything.
export interface Chip { name: string; label?: ReactNode; mark?: string; color?: string; count?: number | null }
export const Chips = ({items, picked, onPick, label}: {items: Chip[]; picked: string[]; onPick: (picked: string[]) => void; label: string}) => <div className="chips" role="group" aria-label={label}>{items.map(i =>
  <button type="button" key={i.name} data-kind={i.name} aria-pressed={picked.includes(i.name)} onClick={() => onPick(picked.includes(i.name) ? picked.filter(n => n !== i.name) : [...picked, i.name])}>{(i.mark || i.color) && <i className={`mark ${i.mark}`} style={vars(i.color)}/>}{i.label || i.name}{i.count != null && <b className="num">{i.count}</b>}</button>)}</div>;

// The first few of a long list, and a button for the rest.
export function Long<T>({items, first, noun, children:draw}: {items: readonly T[]; first: number; noun: string; children: (item: T, i: number, all: readonly T[]) => ReactNode}){
  const [all, setAll] = useState(false);
  return <>{(all ? items : items.slice(0, first)).map(draw)}
    {items.length > first && <button type="button" className="btn wide" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length} ${noun}`}</button>}</>;
}
// Something is wrong, in a line that opens where it is explained.
export const Alert = ({text, cls = "", onOpen}: {text: ReactNode; cls?: string; onOpen?: () => void}) => <button type="button" className={`alert ${cls}`} onClick={onOpen}><Icon name="alert"/><span>{text}</span><Icon name="next"/></button>;
export const More = ({title, open, children}: {title: ReactNode; open?: boolean; children?: ReactNode}) => <details open={open}><summary>{title}<Icon name="next"/></summary>{children}</details>;
export const TimeAxis = ({from, len = DAY}: {from: number; len?: number}) => <div className="axis" dangerouslySetInnerHTML={raw(dayAxis(from, len))}/>;
export const Raw = ({as = "g", code, class:cls, className = cls, ...rest}: {as?: string; code: string; class?: string} & SVGProps<SVGElement>) => createElement(as, {...rest, className, dangerouslySetInnerHTML:raw(code)});

// A name without spaces, like a file's, may break after its dots; a figure stays on one line with its unit.
const soft = <T,>(n: T) => (typeof n !== "string" || n.includes(" ") ? n : n.replace(/\./g, ".\u200b")) as T;
const keep = <T,>(t: T) => (typeof t !== "string" ? t : t.replace(/(\d) (?=(?:s|min|h|days|[MGT]B)\b)| (?=ago\b)/g, "$1\u00a0")) as T;
// The row every list is made of: glyph, text, figure. With href or onOpen the whole row opens something.
// working: under way right now, so it has a ring, filled to pct when that is known. What waits its turn does not move.
export interface RowProps { icon?: IconName; glyph?: ReactNode; color?: string; label?: string; name: ReactNode; title?: string; sub?: ReactNode; bad?: Flag; fig?: ReactNode; working?: Flag; pct?: number | null; guess?: Flag; href?: string | null; onOpen?: () => void; children?: ReactNode }
export function Row({icon, glyph, color = "#5aa5f5", label, name, title, sub, bad, fig, working, pct, guess, href, onOpen, children}: RowProps){
  const away = href && !/^[#/]/.test(href), opens = href || onOpen, cls = `item ${opens ? "opens" : ""}`;
  const inside = <>{glyph || (working ? <Ring icon={icon!} color={color} pct={pct} guess={guess}/> : <Glyph icon={icon!} color={color} label={label}/>)}
  <div className="txt"><div className="n" title={title || (typeof name === "string" ? name : undefined)}>{soft(name)}</div>{sub && <div className={`sub ${bad ? "bad" : ""}`}>{typeof sub === "string" && sub.includes(" · ") ? <Dots text={keep(sub)}/> : keep(sub)}</div>}{children}</div>
  {fig != null && <b className="fig">{fig}</b>}{opens && <Icon name={away ? "out" : "next"} className="ic go"/>}</>;
  // Another page of this app opens without loading it again.
  if (href?.startsWith("/")) return <Link className={cls} to={href} onClick={onOpen}>{inside}</Link>;
  if (href) return <a className={cls} href={href} onClick={onOpen} target={away ? "_blank" : undefined} rel={away ? "noreferrer" : undefined}>{inside}</a>;
  return onOpen ? <button className={cls} type="button" onClick={onOpen}>{inside}</button> : <div className={cls}>{inside}</div>;
}
// A name and its figure over a bar. Bad turns the bar red.
export const Gauge = ({name, value, pct, sub, bad}: {name: ReactNode; value: ReactNode; pct: number; sub?: ReactNode; bad?: Flag}) => <div className={`gauge ${bad ? "full" : ""}`}><div className="row"><span className="n">{name}</span><span className={`num ${bad ? "bad" : ""}`}>{value}</span></div><Meter pct={pct}/>{sub && <div className="sub">{sub}</div>}</div>;
export const Stats = ({items}: {items: [v: ReactNode, k: string, bad?: Flag][]}) => <div className="stats">{items.map(([v, k, bad]) => <div key={k}><b className={bad ? "bad" : ""}>{v}</b><span className="sub">{k}</span></div>)}</div>;

// What makes a chart a slider for the keyboard: at is the place picked out of 0 to last, said is what it shows there.
export const keys = ({label, at, last, step = 1, set, said}: {label?: string; at: number | null; last: number; step?: number; set: (at: number | null) => void; said: string}) => ({role:"slider", tabIndex:0, "aria-label":label, "aria-valuemin":0, "aria-valuemax":last, "aria-valuenow":at ?? last, "aria-valuetext":said, onBlur:() => set(null),
  onKeyDown:(e: KeyboardEvent<SVGSVGElement>) => { const by = ({ArrowLeft:-step, ArrowRight:step, Home:-last, End:last} as Record<string, number>)[e.key]; if (by){ e.preventDefault(); set(Math.max(0, Math.min(last, (at ?? last) + by))); } }});
// Lines over time: {name, color, pts:[[time, value]], now}. Sliding over it puts that moment's values in the legend,
// where a finger does not cover them.
// peak: one line, with its highest value beside its name until a moment is picked.
export interface Line { name: string; color: string; pts: Point[]; now?: number | null }
export interface LineChartProps { id?: string; title?: string; peak?: boolean; cls?: string; lines: Line[]; from: number; len?: number; max: number; text: (v: number) => string; tick?: (v: number) => string | number; note?: (at: number) => ReactNode; label?: string; step?: number }
export function LineChart({id, title, peak, cls = "", lines, from, len = DAY, max, text, tick = text, note, label, step = 300}: LineChartProps){
  const [ref, W] = useWidth(), [at, setAt] = useState<number | null>(null), H = 200;
  const first = Math.ceil(from / step) * step, X = (t: number) => (t - from) / len * W, Y = (v: number) => H - 6 - v / max * (H - 12), then = (l: Line) => l.pts.find(p => p[0] === at)?.[1];
  const move = (e: PointerEvent<SVGSVGElement>) => { const b = ref.current!.getBoundingClientRect(); setAt(Math.round((from + Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * len) / step) * step); };
  const value = (l: Line) => { const v = at ? then(l) : l.now; return v == null ? "–" : text(v); }, said = at && note?.(at);
  const code = [0, max / 2, max].map(v => `<line class="g" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`).join("") +
    lines.map(l => area(l.pts.filter(p => p[0] >= from), X, Y, l.color, .08)).join("") + [max / 2, max].map(v => `<text x="-7" y="${Y(v) + 5}" text-anchor="end">${tick(v)}</text>`).join("");
  return <div className={`cpu ${cls}`}><div className="tl"><div className="legend">{peak ? <div className="row peak"><h3>{title} <span className="sub">{at ? clock(at) : "highest in 24 hours"}</span></h3><b className="fig">{at ? value(lines[0]) : lines[0].pts.length ? text(Math.max(...lines[0].pts.map(p => p[1]))) : "–"}</b></div> : <><h3>{title ? <>{title} <span className="sub num">{at ? clock(at) : "now"}</span></> : at ? clock(at) : "Now"}</h3>
      <div className="values">{lines.map(l => <div key={l.name}><span className="sub"><i className="key" style={{background:l.color}}/>{l.name}</span><b className="fig">{value(l)}</b></div>)}</div></>}
      {note && <p className="sub ran">{said || ""}</p>}</div>
    <div className="plot" ref={ref}><svg id={id} className="plotbox tall" viewBox={`0 0 ${W || 1} ${H}`} {...keys({label, at:at && Math.round((at - first) / step), last:Math.floor(len / step), step:6, set:n => setAt(n == null ? null : first + n * step), said:`${at ? clock(at) : "Now"}: ${lines.map(l => `${l.name} ${value(l)}`).join(", ")}`})} onPointerDown={move} onPointerMove={move} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)}>
      {W > 0 && lines.some(l => l.pts.length) && <Raw code={code}/>}{at && <><line x1={X(at)} x2={X(at)} y1="0" y2={H} stroke="#9aa0a9"/>{lines.map(l => { const v = then(l); return v != null && <circle key={l.name} cx={X(at)} cy={Y(v)} r="5" fill={l.color} stroke="#1d1f23" strokeWidth="2"/>; })}</>}</svg></div></div>
    <div className="tl"><TimeAxis from={from} len={len}/></div></div>;
}
// Something that happens now and then, as marks on a line: {id, from, to (percent), cls, when, what, bad}. It opens to the
// marks one by one, since one can be a few pixels wide.
// kind and about are for what the icon and the colour say, and for what does not fit the row.
export interface Run { id: string | number; from: number; to: number; cls: string; when: string; what: string; bad?: Flag }
export interface TimelineProps { icon: IconName; name: string; kind?: string; about?: ReactNode; title?: string; last: ReactNode; bad?: Flag; going?: Flag; runs: Run[]; noun: string }
export function Timeline({icon, name, kind, about, title, last, bad, going, runs, noun}: TimelineProps){
  const [open, setOpen] = useState(false), clamp = (x: number) => Math.min(100, Math.max(0, x));
  return <div className={`job ${bad ? "failed" : ""}`}><button type="button" className="tl" aria-expanded={open} onClick={() => setOpen(!open)}><span className="name" title={title}><Icon name={bad ? "alert" : icon}/><span>{name}{kind && <span className="unseen">, {kind}</span>}</span></span>
      <span className={`last num ${bad ? "bad" : going ? "going" : ""}`}>{last}<Icon name="next"/></span>
      <span className="track">{runs.map(r => <i key={r.id} className={`run ${r.cls}`} style={{left:`min(${clamp(r.from)}%, 100% - 6px)`, width:`${clamp(r.to) - clamp(r.from)}%`}} data-tip={`${name}, ${r.when}. ${r.what}`}/>)}</span></button>
    {open && <div className="runs">{about && <p className="sub">{about}</p>}<Long items={[...runs].reverse()} first={5} noun={noun}>{r => <div className="row" key={r.id}><span className="num">{r.when}</span><span className={r.bad ? "bad" : "sub"}>{r.what}</span></div>}</Long></div>}</div>;
}
// A panel over the page; on a phone a sheet that can be pulled down. Always in the page, so it can close itself.
export function Sheet({open, onClose, label, children}: {open: boolean; onClose: () => void; label?: string; children?: ReactNode}){
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => sheet(ref.current!), []);
  useEffect(() => { const el = ref.current!; if (open && !el.open){ el.showModal(); el.scrollTop = 0; } else if (!open && el.open) el.close(); }, [open]);
  return <dialog className="sheet" ref={ref} aria-label={label} onClose={onClose}>{open && <div className="in">{children}</div>}</dialog>;
}
