// The top of a page: its state in a word or two, and what is wrong. The other views of the page keep one line of it.
import {useEffect, type ReactNode} from "react";
import {useNavigate} from "react-router";
import {clock} from "./site";
import {WIDE, useWide} from "./hooks";
import {useLoaded, useView} from "./page";
import {Alert, Dots, Icon, Raw, Tabs, type Flag, type TabItem} from "./ui";

const HILLS = '<path d="M0 70C170 20 330 80 520 50S860 20 1000 56 1140 60 1200 44V190H0Z" fill="var(--hill)"/><path d="M0 116C260 100 520 122 780 110S1100 104 1200 112V190H0Z" fill="#111c30"/>';
// wrong: [text, the address, view or view#card that explains it, "warn" when nothing has failed yet], worst first.
export type Wrong = [text: string, to: string, cls?: string];
export const Alerts = ({wrong, off}: {wrong: Wrong[]; off?: Flag}) => {
  const {showView} = useView(), navigate = useNavigate();
  const go = (to: string) => () => { if (to.startsWith("/")) navigate(to); else { const [view, at] = to.split("#"); showView(view, at); } };
  return wrong.length > 0 && <div className={`alerts ${off ? "off" : ""}`}>{wrong.map(([text, to, cls]) => <Alert key={text} text={text} cls={cls} onOpen={go(to)}/>)}</div>;
};
export const Hills = () => <Raw as="svg" className="hills" viewBox="0 0 1200 190" preserveAspectRatio="none" aria-hidden="true" code={HILLS}/>;

// unit: small, after the title. from: the source, or sources, whose last answer is the page's age. short: what the one line of the other views says, when why is too long for it.
export interface HeroProps { page: string; cls: string; title: string; unit?: Flag; why?: string; short?: string | false | null; wrong?: Wrong[]; from: string | string[]; children?: ReactNode }
export function Hero({page, cls, title, unit, why = "", short, wrong = [], from, children}: HeroProps){
  const {view, home, showView} = useView(), loaded = useLoaded(), wide = useWide(), brief = view !== home, say = brief && !wide && short || why, age = Math.min(...[from].flat().map(f => loaded[f] || Infinity));
  useEffect(() => { document.title = title === "Loading…" ? page : `${title}${unit ? ` ${unit}` : ""} · ${page}`; }, [title, unit]);
  return <section className={`scene ${cls} ${brief ? "brief" : ""} ${unit || title.length > 9 ? "long" : ""}`}><Hills/>
    <header><h1>{title}{unit && <small> {unit}</small>}</h1><span id="why">{wrong.length > 0 && <span className={`wrong ${wrong[0][2] || ""}`}>{wrong[0][0]}</span>}<Dots text={say}/></span>{wrong.length > 1 && <b className="rest">+{wrong.length - 1} more</b>}<span id="updated">{age < Infinity && `Updated ${clock(age)}`}</span>{brief && <button type="button" className="back" aria-label="Show the overview" onClick={() => showView(home)}><Icon name="next"/></button>}</header>
    <Alerts wrong={wrong} off={brief}/>{children}</section>;
}
// Two to four figures along the foot of the hero: [label, value, old when its source has stopped answering].
export const Strip = ({items}: {items: [k: string, v: ReactNode, old?: Flag][]}) => { const {view, home} = useView(); return <div className={`strip ${view === home ? "" : "off"}`}>{items.map(([k, v, old]) => <div key={k} className={old ? "past" : ""}><span>{k}{old && <em className="unseen">, old data</em>}</span><b className="fig">{v}</b></div>)}</div>; };

// The page below the hero. A phone shows the view that is picked, a wide screen all of them: {id, name, bad, body, cls}.
export interface View extends TabItem { body: ReactNode; cls?: string }
export function Views({views}: {views: View[]}){
  const {view, home, showView} = useView();
  // An address that names a view opens at it on a wide screen too, where the view is further down the page.
  useEffect(() => { if (view !== home && WIDE.matches) showView(view); }, []);
  return <><Tabs label="Part of the page" items={views} value={view} onPick={showView}/>
    {views.map(v => <div key={v.id} id={`part-${v.id}`} className={`view ${v.cls || ""} ${v.id === view ? "" : "off"}`}>{v.body}</div>)}</>;
}
