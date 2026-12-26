// The top of a page: its state in a word or two, and what is wrong. The other views of the page keep one line of it.
import {html, useEffect} from "./preact.js";
import {showView, useStore, useWide} from "./store.js";
import {Alert, Dots, Icon, Raw, Tabs} from "./ui.js";

const HILLS = '<path d="M0 70C170 20 330 80 520 50S860 20 1000 56 1140 60 1200 44V190H0Z" fill="var(--hill)"/><path d="M0 116C260 100 520 122 780 110S1100 104 1200 112V190H0Z" fill="#111c30"/>';
// wrong: [text, the address, view or view#card that explains it, "warn" when nothing has failed yet], worst first.
const go = to => () => { if (to.startsWith("/")) location.href = to; else showView(...to.split("#")); };
export const Alerts = ({wrong, off}) => wrong.length > 0 && html`<div class="alerts ${off ? "off" : ""}">${wrong.map(([text, to, cls]) => html`<${Alert} key=${text} text=${text} cls=${cls} onOpen=${go(to)}/>`)}</div>`;
export const Hills = () => html`<${Raw} as="svg" class="hills" viewBox="0 0 1200 190" preserveAspectRatio="none" aria-hidden="true" code=${HILLS}/>`;

// unit: small, after the title. from: the source, or sources, whose last answer is the page's age. short: what the one line of the other views says, when why is too long for it.
export function Hero({page, cls, title, unit, why = "", short, wrong = [], from, children}){
  const view = useStore(s => s.view), home = useStore(s => s.home), wide = useWide(), brief = view !== home, say = brief && !wide && short || why, age = Math.min(...[from].flat().map(f => loaded[f] || Infinity));
  useEffect(() => { document.title = title === "Loading…" ? page : `${title}${unit ? ` ${unit}` : ""} · ${page}`; }, [title, unit]);
  return html`<section class="scene ${cls} ${brief ? "brief" : ""} ${unit || title.length > 9 ? "long" : ""}"><${Hills}/>
    <header><h1>${title}${unit && html`<small> ${unit}</small>`}</h1><span id="why">${wrong.length > 0 && html`<span class="wrong ${wrong[0][2] || ""}">${wrong[0][0]}</span>`}<${Dots} text=${say}/></span>${wrong.length > 1 && html`<b class="rest">+${wrong.length - 1} more</b>`}<span id="updated">${age < Infinity && `Updated ${clock(age)}`}</span>${brief && html`<button type="button" class="back" aria-label="Show the overview" onClick=${() => showView(home)}><${Icon} name="next"/></button>`}</header>
    <${Alerts} wrong=${wrong} off=${brief}/>${children}</section>`;
}
// Two to four figures along the foot of the hero: [label, value, old when its source has stopped answering].
export const Strip = ({items}) => { const view = useStore(s => s.view), home = useStore(s => s.home); return html`<div class="strip ${view === home ? "" : "off"}">${items.map(([k, v, old]) => html`<div key=${k} class=${old ? "past" : ""}><span>${k}${old && html`<em class="unseen">, old data</em>`}</span><b class="fig">${v}</b></div>`)}</div>`; };

// The page below the hero. A phone shows the view that is picked, a wide screen all of them: {id, name, bad, body, cls}.
export function Views({views}){
  const view = useStore(s => s.view);
  return html`<${Tabs} label="Part of the page" items=${views} value=${view} onPick=${showView}/>
    ${views.map(v => html`<div key=${v.id} id="part-${v.id}" class="view ${v.cls || ""} ${v.id === view ? "" : "off"}">${v.body}</div>`)}`;
}
