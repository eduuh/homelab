// The Deploy now card: starts wira360's deploy workflows on GitHub, and shows how the last ones went.
// nginx (default.conf.template) holds the token and the list of what may be deployed.
import {useState, type ChangeEvent} from "react";
import {LOGIN, ago, dur} from "./site";
import {refresh as ask} from "./store";
import {usePick} from "./page";
import {PROMOTED, RELEASED, activity, type Build, type Builds, type Deploy} from "./sources";
import {Card, Empty, Glyph, Long, type IconName} from "./ui";

// The loaders are in sources.ts, which names the page's sources and so cannot take them from here.
export {PROMOTED, loadBuilds, loadJobs, loadRuns} from "./sources";

const CHANGED = "changed";
export const APPS: Record<string, string> = {"forge-web":"Forge", "forge-api-host":"Forge API", "sokoni-web":"Sokoni", "admin-web":"Admin", "typing-web":"Typing", "hotspot-web":"Hotspot", "portfolio-web":"Portfolio", "cards-web":"Cards"};
export const SITES: Record<string, string> = {"blog-web":"Blog", "dsa-web":"Byte Safari", "personal-web":"Work", "docs-web":"Docs"};
// Content Release also uploads these to Cloudflare, where the public reads them.
const PUBLIC = ["blog-web", "dsa-web"];
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,100}$/;
// Only main's sites can ship. A branch's API would run its migrations on the live database, so that is left to
// npm run deploy, which backs the database up first.
const takesBranch = (p: string) => p in APPS && p.endsWith("-web");

async function start(url: string){
  let r: Response;
  try { r = await fetch(url, {method:"POST", credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(20000)}); }
  catch { throw new Error("No answer, so it may have started. Look below before trying again"); }
  if (r.type === "opaqueredirect") throw new Error(`${LOGIN}. Reload the page`);
  if (!r.ok) throw new Error([401, 403].includes(r.status) ? "GitHub refused this page's token" : `Not started: error ${r.status}`);
}

// ---------- production ----------
const label = (p: string) => APPS[p] || SITES[p];
interface Note { bad?: boolean; text: string }
const isOpen = (r: Deploy) => r.status === "queued" || r.status === "running";
// "Main" for main's newest commit, else the build's own name.
function Tag({tag, main}: {tag?: string; main?: string | null}){
  const sha = tag?.match(/^sha-([0-9a-f]{7})$/)?.[1];
  return sha && main?.startsWith(sha) ? <b title={tag}>Main</b> : <>{tag || "unknown"}</>;
}
// Where a site stands: the public build and since when, whether the homelab has the same, and what the button does.
interface Standing { tag?: string; at?: number; same: boolean; open: boolean; why: string; ask: string; path: string }
type Stand = (app: string, build: Build | undefined, runs: Deploy[]) => Standing;
const promoted: Stand = (app, build, runs) => {
  const past = runs.filter(r => r.title.startsWith(`Promote ${app} `)), last = past.find(r => r.status === "success"), tag = last?.title.split(" ").at(-1);
  const same = !!build && tag === build.tag;
  return {tag, at:last?.end, same, open:past.some(isOpen), why:build?.local ? "Deployed by hand: merge it first" : same ? "Production has this build" : "",
    ask:`Make ${build?.tag} public at ${PROMOTED[app]}?`, path:`/api/deploy/live/${app}/${build?.tag}`};
};
const released: Stand = (app, build, runs) => {
  const own = runs.filter(r => r.title === `Deploy ${app}`), done = own.find(r => !isOpen(r)), last = own.find(r => r.status === "success"), tagOf = (r?: Deploy) => r && `sha-${r.sha.slice(0, 7)}`;
  // The homelab's build is the public one, unless it was deployed by hand or its release broke off before Cloudflare.
  const broke = done && done.status !== "success" && tagOf(done) === build?.tag, tag = !build || build.local || broke ? tagOf(last) : build.tag;
  // A new post needs no new build, so a site already on main can still be deployed.
  return {tag, at:last && tagOf(last) === tag ? last.end : undefined, same:!!tag && tag === build?.tag, why:"",
    open:own.some(isOpen) || runs.some(r => isOpen(r) && /^(Deploy (all sites|changed)|Scheduled deploy of the sites)$/.test(r.title)),
    ask:`Deploy the latest main to ${RELEASED[app]}? The homelab's copy is updated too.`, path:`/api/deploy/site/${app}`};
};
function Live({app, url, stand, builds, runs}: {app: string; url: string; stand: Stand; builds: Builds | null; runs: Deploy[] | null}){
  const [step, setStep] = useState(""), [note, setNote] = useState<Note | null>(null), [build, ...more] = builds?.apps[app] || [], main = builds?.main;
  const s = stand(app, build, runs || []);
  const why = !build || !runs ? "Waiting for data" : more.length ? "The homelab is changing versions" : s.open ? "On its way to production" : s.why;
  const go = async () => {
    setStep("sending");
    try { await start(s.path); setNote({text:"Asked GitHub to deploy it. It shows under Deploy now in a few seconds."}); refresh(); }
    catch (e){ setNote({bad:true, text:`${(e as Error).message}.`}); }
    setStep("");
  };
  return <div className="live"><Glyph icon="web" color={s.same ? "#3ecf6e" : "#5aa5f5"}/>
    <span className="txt"><b>{label(app)}</b> <a className="sub" href={`https://${url}`} target="_blank" rel="noreferrer">{url}</a>
      <span className="sub">Homelab: <Tag tag={build?.tag} main={main}/> · Production: <Tag tag={s.tag} main={main}/>{s.at ? `, ${ago(s.at)}` : ""}</span></span>
    {step === "sure" ? <span className="ask"><button type="button" className="btn go" disabled={!!why} onClick={go}>Yes, make it public</button><button type="button" className="btn" onClick={() => setStep("")}>Cancel</button></span>
      : <button type="button" className="btn" disabled={!!why || step === "sending"} onClick={() => { setNote(null); setStep("sure"); }}>{step === "sending" ? "Starting…" : "Deploy to production"}</button>}
    <p className={`say ${note?.bad ? "bad" : "sub"}`} role="status">{step === "sure" ? s.ask : note?.text || why}</p></div>;
}
export function Production(){
  const builds = usePick(activity, s => s.builds), runs = usePick(activity, s => s.runs), errors = usePick(activity, s => s.errors);
  const rows = (sites: Record<string, string>, stand: Stand) => Object.entries(sites).map(([app, url]) => <Live key={app} app={app} url={url} stand={stand} builds={builds} runs={runs}/>);
  return <Card title="Production" className="ship" stale={errors["GitHub Actions"] || errors["App versions"]}>{rows(PROMOTED, promoted)}{rows(RELEASED, released)}</Card>;
}

const refresh = () => setTimeout(() => ask(activity.sources.runs), 12000);   // the poll reports errors
const STATUS: Record<string, [string, string, IconName]> = {queued:["Waiting for the runner", "#f5b041", "cycle"], running:["Deploying", "#5aa5f5", "ship"], success:["Finished", "#3ecf6e", "check"], cancelled:["Cancelled", "#8a94a3", "back"]};
function Run({r}: {r: Deploy}){
  const [text, color, icon] = STATUS[r.status] || ["Failed", "#ff5c5c", "alert"], open = r.status === "queued" || r.status === "running";
  return <a className="dep" href={r.url} target="_blank" rel="noreferrer"><Glyph icon={icon} color={color}/>
    <span className="txt"><b>{r.title}</b><span className="sub"><span className={text === "Failed" ? "bad" : ""}>{text}</span> · {open ? `started ${ago(r.at)}` : `${ago(r.end)}, took ${dur(r.end - r.at)}`}</span></span></a>;
}
export function DeployNow(){
  const runs = usePick(activity, s => s.runs), errors = usePick(activity, s => s.errors);
  const [product, setProduct] = useState(CHANGED), [branch, setBranch] = useState(""), [step, setStep] = useState(""), [note, setNote] = useState<Note | null>(null);
  const name = product === CHANGED ? "everything that changed" : APPS[product] || SITES[product], from = takesBranch(product) && branch.trim() || "main", valid = BRANCH.test(from);
  const change = (set: (v: string) => void) => (e: ChangeEvent<HTMLSelectElement | HTMLInputElement>) => { set(e.target.value); setStep(""); setNote(null); };
  const go = async () => {
    setStep("sending"); setNote(null);
    const urls = product === CHANGED ? ["/api/deploy/app/changed", "/api/deploy/site/changed"] : product in SITES ? [`/api/deploy/site/${product}`] : [`/api/deploy/app/${product}${from === "main" ? "" : `?branch=${from}`}`];
    const bad = (await Promise.allSettled(urls.map(start))).flatMap((r, i) => r.status === "rejected" ? [`${urls.length > 1 ? `${["Apps", "Sites"][i]}: ` : ""}${r.reason.message}.`] : []);
    setNote(bad.length ? {bad:true, text:bad.join(" ")} : {text:`Asked GitHub to deploy ${name} from ${from}. It shows below in a few seconds.`}); setStep("");
    refresh();
  };
  const options = (list: Record<string, string>) => Object.entries(list).map(([id, label]) => <option key={id} value={id}>{label}</option>);
  return <Card title="Deploy now" className="ship" stale={errors["GitHub Actions"]}>
    <form onSubmit={e => { e.preventDefault(); if (valid) step === "sure" ? go() : setStep("sure"); }}>
      <label><span className="sub">What</span><select value={product} onChange={change(setProduct)}><option value={CHANGED}>Everything that changed</option><optgroup label="Apps">{options(APPS)}</optgroup><optgroup label="Sites">{options(SITES)}</optgroup></select></label>
      {takesBranch(product) && <label><span className="sub">Branch</span><input type="text" placeholder="main" autoCapitalize="off" autoComplete="off" spellCheck={false} value={branch} onChange={change(setBranch)}/></label>}
      {step === "sure" ? <><button type="submit" className="btn go">Yes, deploy</button><button type="button" className="btn" onClick={() => setStep("")}>Cancel</button></>
        : <button type="submit" className="btn go" disabled={!valid || step === "sending"}>{step === "sending" ? "Starting…" : "Deploy"}</button>}
    </form>
    <p className={`say ${note?.bad ? "bad" : "sub"}`} role="status">{!valid ? "That is not a branch name" : step === "sure" ? `Deploy ${name} from ${from} to the homelab?${product === CHANGED ? " If the blog or Byte Safari changed, their public sites are updated too." : PUBLIC.includes(product) ? " Its public site is updated too." : ""}` : note?.text}</p>
    {runs ? <div className="ships"><Long items={runs} first={4} noun="deploys">{r => <Run key={r.id} r={r}/>}</Long></div> : <Empty>{errors["GitHub Actions"] ? "No data: GitHub Actions did not answer" : "Waiting for data"}</Empty>}</Card>;
}
