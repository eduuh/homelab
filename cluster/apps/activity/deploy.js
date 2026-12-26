// The Deploy now card: starts wira360's deploy workflows on GitHub, and shows how the last ones went.
// nginx (default.conf.template) holds the token and the list of what may be deployed.
import {html, useState} from "./preact.js";
import {setState, useStore} from "./store.js";
import {Card, Empty, Glyph, Long} from "./ui.js";

const CHANGED = "changed";
export const APPS = {"forge-web":"Forge", "forge-api-host":"Forge API", "sokoni-web":"Sokoni", "admin-web":"Admin", "typing-web":"Typing", "hotspot-web":"Hotspot", "portfolio-web":"Portfolio"};
export const SITES = {"blog-web":"Blog", "dsa-web":"Byte Safari", "personal-web":"Work", "docs-web":"Docs"};
// Content Release also uploads these to Cloudflare, where the public reads them.
const PUBLIC = ["blog-web", "dsa-web"];
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,100}$/;
// Only main's sites can ship. A branch's API would run its migrations on the live database, so that is left to
// npm run deploy, which backs the database up first.
const takesBranch = p => p in APPS && p.endsWith("-web");

// What a run is for. A merge's own title only names the branch; the pull request's title is the paragraph after it.
function titleOf(r){
  if (r.event !== "push") return r.display_title;
  const [first, second] = (r.head_commit?.message || r.display_title).split(/\n+/), pr = first.match(/^Merge pull request (#\d+)/)?.[1];
  return `${r.name}: ${/^Merge /.test(first) && second ? `${second}${pr ? ` (${pr})` : ""}` : first}`;
}
export async function loadRuns(){
  const both = await Promise.all(["images", "content", "promote"].map(w => getJSON(`/api/deploys/${w}`)));
  return both.flatMap(r => r.workflow_runs).map(r => ({id:r.id, title:titleOf(r), sha:r.head_sha, url:r.html_url, at:Date.parse(r.created_at) / 1000,
    end:Date.parse(r.updated_at) / 1000, status:r.status === "completed" ? r.conclusion : r.status === "in_progress" ? "running" : "queued"})).sort((a,b) => b.at - a.at);
}
// mt5 is private and this page has no token for it.
const JOB_REPOS = ["homelab", "keyflow", "workspan", "wira360"];
// The job each busy runner is on, by the runner's name, which no two repos share. A release also says what it
// releases; pull requests never run on a release runner.
export async function loadJobs(){
  const out = {};
  await Promise.all(JOB_REPOS.map(async repo => Promise.all((await getJSON(`/api/jobs/${repo}`)).workflow_runs.map(async r => {
    const what = repo !== "wira360" || r.event === "pull_request" ? "" : titleOf(r);
    for (const j of (await getJSON(`/api/jobs/${repo}/${r.id}`)).jobs) if (j.status === "in_progress") out[j.runner_name] = {what, step:j.name, url:j.html_url};
  }))));
  return out;
}
async function start(url){
  let r;
  try { r = await fetch(url, {method:"POST", credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(20000)}); }
  catch { throw new Error("No answer, so it may have started. Look below before trying again"); }
  if (r.type === "opaqueredirect") throw new Error(`${LOGIN}. Reload the page`);
  if (!r.ok) throw new Error([401, 403].includes(r.status) ? "GitHub refused this page's token" : `Not started: error ${r.status}`);
}

// ---------- production ----------
// The sites Cloudflare serves to the public only when someone promotes the homelab's build.
export const PROMOTED = {"personal-web":"work.eduuh.com"};
// Content Release puts these on Cloudflare right after it pins the same build in the homelab, so a deploy updates both.
export const RELEASED = {"blog-web":"eduuh.com"};
const label = p => APPS[p] || SITES[p];
// Which build of each the homelab runs, and wira360's newest commit on main. Two builds at once means it is changing over.
export async function loadBuilds(){
  // Without main, which the token may not be allowed to read, the card shows every build by its sha.
  const [rows, main] = await Promise.all([prom(`count by (image_spec)(kube_pod_container_info{image_spec=~".*/(${Object.keys({...RELEASED, ...PROMOTED}).join("|")}):.+"})`),
    getJSON("/api/main").then(r => r.object.sha).catch(() => null)]), apps = {};
  for (const {metric} of rows){ const [, host, app, tag] = metric.image_spec.match(/^([^/]+)\/(?:.*\/)?([a-z-]+):([^@]+)/); (apps[app] ||= []).push({tag, local:host !== "ghcr.io"}); }
  return {apps, main};
}
const isOpen = r => r.status === "queued" || r.status === "running";
// "Main" for main's newest commit, else the build's own name.
function Build({tag, main}){
  const sha = tag?.match(/^sha-([0-9a-f]{7})$/)?.[1];
  return sha && main?.startsWith(sha) ? html`<b title=${tag}>Main</b>` : tag || "unknown";
}
function promoted(app, build, runs){
  const past = runs.filter(r => r.title.startsWith(`Promote ${app} `)), last = past.find(r => r.status === "success"), tag = last?.title.split(" ").at(-1);
  const same = build && tag === build.tag;
  return {tag, at:last?.end, same, open:past.some(isOpen), why:build?.local ? "Deployed by hand: merge it first" : same ? "Production has this build" : "",
    ask:`Make ${build?.tag} public at ${PROMOTED[app]}?`, path:`/api/deploy/live/${app}/${build?.tag}`};
}
function released(app, build, runs){
  const own = runs.filter(r => r.title === `Deploy ${app}`), done = own.find(r => !isOpen(r)), last = own.find(r => r.status === "success"), tagOf = r => r && `sha-${r.sha.slice(0, 7)}`;
  // The homelab's build is the public one, unless it was deployed by hand or its release broke off before Cloudflare.
  const broke = done && done.status !== "success" && tagOf(done) === build?.tag, tag = !build || build.local || broke ? tagOf(last) : build.tag;
  // A new post needs no new build, so a site already on main can still be deployed.
  return {tag, at:tag && tagOf(last) === tag ? last.end : null, same:tag && tag === build?.tag, why:"",
    open:own.some(isOpen) || runs.some(r => isOpen(r) && /^(Deploy (all sites|changed)|Scheduled deploy of the sites)$/.test(r.title)),
    ask:`Deploy the latest main to ${RELEASED[app]}? The homelab's copy is updated too.`, path:`/api/deploy/site/${app}`};
}
function Live({app, url, state, builds, runs}){
  const [step, setStep] = useState(""), [note, setNote] = useState(null), [build, ...more] = builds?.apps[app] || [], main = builds?.main;
  const {tag, at, same, open, ask, path, ...rest} = state(app, build, runs || []);
  const why = !build || !runs ? "Waiting for data" : more.length ? "The homelab is changing versions" : open ? "On its way to production" : rest.why;
  const go = async () => {
    setStep("sending");
    try { await start(path); setNote({text:"Asked GitHub to deploy it. It shows under Deploy now in a few seconds."}); refresh(); }
    catch (e){ setNote({bad:true, text:`${e.message}.`}); }
    setStep("");
  };
  return html`<div class="live"><${Glyph} icon="web" color=${same ? "#3ecf6e" : "#5aa5f5"}/>
    <span class="txt"><b>${label(app)}</b> <a class="sub" href="https://${url}" target="_blank" rel="noreferrer">${url}</a>
      <span class="sub">Homelab: <${Build} tag=${build?.tag} main=${main}/> · Production: <${Build} tag=${tag} main=${main}/>${at ? `, ${ago(at)}` : ""}</span></span>
    ${step === "sure" ? html`<span class="ask"><button type="button" class="btn go" disabled=${!!why} onClick=${go}>Yes, make it public</button><button type="button" class="btn" onClick=${() => setStep("")}>Cancel</button></span>`
      : html`<button type="button" class="btn" disabled=${!!why || step === "sending"} onClick=${() => { setNote(null); setStep("sure"); }}>${step === "sending" ? "Starting…" : "Deploy to production"}</button>`}
    <p class="say ${note?.bad ? "bad" : "sub"}" role="status">${step === "sure" ? ask : note?.text || why}</p></div>`;
}
export function Production(){
  const builds = useStore(s => s.builds), runs = useStore(s => s.runs), errors = useStore(s => s.errors);
  const rows = (sites, state) => Object.entries(sites).map(([app, url]) => html`<${Live} key=${app} app=${app} url=${url} state=${state} builds=${builds} runs=${runs}/>`);
  return html`<${Card} title="Production" class="ship" stale=${errors["GitHub Actions"] || errors["App versions"]}>${rows(RELEASED, released)}${rows(PROMOTED, promoted)}<//>`;
}

const refresh = () => setTimeout(() => loadRuns().then(runs => setState({runs})).catch(() => {}), 12000);   // the poll reports errors
const STATUS = {queued:["Waiting for the runner", "#f5b041", "cycle"], running:["Deploying", "#5aa5f5", "ship"], success:["Finished", "#3ecf6e", "check"], cancelled:["Cancelled", "#8a94a3", "back"]};
function Run({r}){
  const [text, color, icon] = STATUS[r.status] || ["Failed", "#ff5c5c", "alert"], open = r.status === "queued" || r.status === "running";
  return html`<a class="dep" href=${r.url} target="_blank" rel="noreferrer"><${Glyph} icon=${icon} color=${color}/>
    <span class="txt"><b>${r.title}</b><span class="sub"><span class=${text === "Failed" ? "bad" : ""}>${text}</span> · ${open ? `started ${ago(r.at)}` : `${ago(r.end)}, took ${dur(r.end - r.at)}`}</span></span></a>`;
}
export function DeployNow(){
  const runs = useStore(s => s.runs), errors = useStore(s => s.errors);
  const [product, setProduct] = useState(CHANGED), [branch, setBranch] = useState(""), [step, setStep] = useState(""), [note, setNote] = useState(null);
  const name = product === CHANGED ? "everything that changed" : APPS[product] || SITES[product], from = takesBranch(product) && branch.trim() || "main", valid = BRANCH.test(from);
  const change = set => e => { set(e.target.value); setStep(""); setNote(null); };
  const go = async () => {
    setStep("sending"); setNote(null);
    const urls = product === CHANGED ? ["/api/deploy/app/changed", "/api/deploy/site/changed"] : product in SITES ? [`/api/deploy/site/${product}`] : [`/api/deploy/app/${product}${from === "main" ? "" : `?branch=${from}`}`];
    const bad = (await Promise.allSettled(urls.map(start))).flatMap((r, i) => r.status === "rejected" ? [`${urls.length > 1 ? `${["Apps", "Sites"][i]}: ` : ""}${r.reason.message}.`] : []);
    setNote(bad.length ? {bad:true, text:bad.join(" ")} : {text:`Asked GitHub to deploy ${name} from ${from}. It shows below in a few seconds.`}); setStep("");
    refresh();
  };
  const options = list => Object.entries(list).map(([id, label]) => html`<option key=${id} value=${id} selected=${id === product}>${label}</option>`);
  return html`<${Card} title="Deploy now" class="ship" stale=${errors["GitHub Actions"]}>
    <form onSubmit=${e => { e.preventDefault(); if (valid) step === "sure" ? go() : setStep("sure"); }}>
      <label><span class="sub">What</span><select onChange=${change(setProduct)}><option value=${CHANGED} selected=${product === CHANGED}>Everything that changed</option><optgroup label="Apps">${options(APPS)}</optgroup><optgroup label="Sites">${options(SITES)}</optgroup></select></label>
      ${takesBranch(product) && html`<label><span class="sub">Branch</span><input type="text" placeholder="main" autocapitalize="off" autocomplete="off" spellcheck=${false} value=${branch} onInput=${change(setBranch)}/></label>`}
      ${step === "sure" ? html`<button type="submit" class="btn go">Yes, deploy</button><button type="button" class="btn" onClick=${() => setStep("")}>Cancel</button>`
        : html`<button type="submit" class="btn go" disabled=${!valid || step === "sending"}>${step === "sending" ? "Starting…" : "Deploy"}</button>`}
    </form>
    <p class="say ${note?.bad ? "bad" : "sub"}" role="status">${!valid ? "That is not a branch name" : step === "sure" ? `Deploy ${name} from ${from} to the homelab?${product === CHANGED ? " If the blog or Byte Safari changed, their public sites are updated too." : PUBLIC.includes(product) ? " Its public site is updated too." : ""}` : note?.text}</p>
    ${runs ? html`<div class="ships"><${Long} items=${runs} first=${4} noun="deploys">${r => html`<${Run} key=${r.id} r=${r}/>`}<//></div>` : html`<${Empty}>${errors["GitHub Actions"] ? "No data: GitHub Actions did not answer" : "Waiting for data"}<//>`}<//>`;
}
