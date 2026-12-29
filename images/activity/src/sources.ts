// What the Activity page reads, and what it concludes from it. No drawing here.
import {DAY, FULL, type Point, type Sample, ago, big, dur, getJSON, ip, machine, mbps, now, prom} from "./site";
import {type Data, known, need, page, source} from "./store";
import type {IconName} from "./ui";

export const BUSY = 50, VERY_BUSY = 80, STORAGE_WAIT = 20;   // percent of one node, over 5 minutes
const ROUTINE = 48;                                // runs a day above which a job is background noise
const LABELS: Record<string, string> = {
  "kube-system/etcd-snapshot": "Cluster state backup (etcd)",
  "longhorn-system/daily-backup": "Daily volume backup",
  "longhorn-system/weekly-backup": "Weekly volume backup",
  "longhorn-system/frequent-snapshot": "Volume snapshots",
  "longhorn-system/snapshot-cleanup": "Snapshot cleanup",
  "longhorn-system/filesystem-trim": "Volume trim",
  // Helm runs these two on every upgrade of the monitoring chart, and deletes each as it succeeds.
  "monitoring/monitoring-kube-prometheus-admission-create": "Monitoring upgrade: webhook certificate",
  "monitoring/monitoring-kube-prometheus-admission-patch": "Monitoring upgrade: webhook patch",
  "registry/image-cache-prewarm": "Image cache refresh",
  "media/recyclarr": "Recyclarr sync",
  "media/media-archiver": "Media archiver",
  "jobs/job-scout": "Job scout",
  "authentik/blueprint-discovery": "Authentik blueprints"
};
const label = (ns: string, name: string) => LABELS[`${ns}/${name}`] ||
  (name === "postgres-backup" ? `${ns[0].toUpperCase()}${ns.slice(1)} database backup` : `${name} (${ns})`);
export const kind = (n: string): IconName => /postgres|etcd/.test(n) ? "db" : /snapshot/.test(n) ? "camera" : /backup/.test(n) ? "backup" : /image-cache/.test(n) ? "box" : /recyclarr|media|portable/.test(n) ? "film" : /scout/.test(n) ? "search" : "cog";

// A GitHub Actions runner's pod runs all the time, with or without a job. A job shows as extra processes: an idle
// runner has 3, and wira360's CI ones keep 2 of Nx's afterwards. The first 5 minutes are the pod installing its tools.
const RUNNER = 'namespace="ci-runner",container="runner"';
const runners = (op: string, a: number, b: number) => `max by (pod, node)(container_processes{${RUNNER},pod!~"wira360-ci-.*"} ${op} ${a} or container_processes{${RUNNER},pod=~"wira360-ci-.*"} ${op} ${b})`;
const CI_BUSY = `${runners(">", 3, 5)} unless on (pod) (time() - max by (pod)(container_start_time_seconds{${RUNNER}}) < 300)`;
const CI_IDLE = `max by (pod)(max_over_time(timestamp(${runners("<=", 3, 5)})[6h:1m]))`;
const CI_REPOS = "workspan workspan homelab mt5 keyflow homelab mt5".split(" ");   // REPOS in repo-runners.yaml
const ciRepo = (pod: string): string | undefined => /^wira360/.test(pod) ? "wira360" : CI_REPOS[+pod.split("-").at(-1)!];
const ciName = (pod: string) => /^wira360-release/.test(pod) ? "Release of wira360" : `CI for ${ciRepo(pod) || pod}`;
// The name each pod's runner has on GitHub: RUNNER_NAME in ci-runner.yaml, and repo-runners/register.sh.
const ciRunner = (pod: string) => /^wira360/.test(pod) ? pod.replace(/^wira360-(.+)-[^-]+-[^-]+$/, "wira360-cluster-$1") : pod.replace("repo-runner", "cluster");
// Until the job is known, the repo's running workflows.
const runsLink = (repo?: string) => repo && `https://github.com/eduuh/${repo}/actions?query=is%3Ain_progress`;

// ---------- loading ----------
export interface Lead { ns: string; v: number }
export interface Node { name: string; ip: string; cpu: number | null; wait: number | null; net: number | null; disk: number | null; cores?: Lead; reads?: Lead; writes?: Lead }
export interface JobRun { ns: string; name: string; start: number; end?: number; failed?: boolean; active?: boolean }
export interface Group { id: string; label: string; name: string; runs: JobRun[]; routine: boolean; usual?: number }
export interface Prom {
  nodes: Node[]; wan: number | null; groups: Group[]; top: {ns: string; cores: number}[];
  rebuild: {pvc: string; pct: number}[]; restore: {volume: string; pct: number}[]; rollout: {name: string; stuck: boolean}[];
  ci: {pod: string; node: string; since: number}[]; backups: number[];
}
// Time spent waiting on storage is not work, so it is left out here and shown as its own state.
const CPU = '100 * avg by (instance)(sum without (mode)(rate(node_cpu_seconds_total{mode!~"idle|iowait"}[5m])))';
const nic = (dir: string) => `max by (instance)(rate(node_network_${dir}_bytes_total{device=~"en.*"}[5m]))`;
// The app doing the most on each machine. Longhorn only moves data for the others.
const most = (metric: string, skip = "") => prom(`topk by (node)(1, sum by (node, namespace)(rate(${metric}{container!=""${skip}}[5m])))`);
// The firewall's own counters, so this covers every device at home, not just the lab.
const wan = (dir: string) => `opnsense_interfaces_${dir}_bytes_total{interface="WAN"}`;

export async function loadProm(): Promise<Prom>{
  const perJob = (m: string) => prom(`max by (namespace, job_name)(last_over_time(${m}[24h]))`);
  const [info, cpu, wait, net, disk, top, active, owner, start, done, failed, rebuild, restore, rollout, backups, line, cores, reads, writes, ci, ciIdle] = await Promise.all([
    prom("max by (node, internal_ip)(kube_node_info)"), prom(CPU),
    prom('100 * avg by (instance)(rate(node_cpu_seconds_total{mode="iowait"}[5m]))'),
    // Every node has a gigabit link; the desktop's VM does not report its speed.
    prom(`100 / 125e6 * (${nic("receive")} > ${nic("transmit")} or ${nic("transmit")})`),
    prom('100 * max by (instance)(rate(node_disk_io_time_seconds_total{device=~"nvme.*|vd.*"}[5m]))'),
    prom('topk(8, sum by (namespace)(rate(container_cpu_usage_seconds_total{container!=""}[5m])))'),
    prom("max by (namespace, job_name)(kube_job_status_active) > 0"),
    prom("max by (namespace, job_name, owner_name)(last_over_time(kube_job_owner[24h]))"),
    perJob("kube_job_status_start_time"), perJob("kube_job_status_completion_time"),
    prom('max by (namespace, job_name)(last_over_time(kube_job_failed{condition="true"}[24h])) > 0'),
    prom("max by (pvc)(longhorn_engine_rebuild_progress) < 100"),
    prom('min by (volume)(longhorn_engine_restore_progress{restoring="true"})'),
    // Kubernetes keeps the reason NewReplicaSetAvailable once an update is done, even if the app crashes later.
    prom('max by (namespace, deployment, status)(kube_deployment_status_condition{condition="Progressing",reason!~"NewReplicaSetAvailable|DeploymentPaused"}) == 1'),
    prom("max by (volume)(longhorn_volume_last_backup_at) > 0"),
    prom(`sum(rate(${wan("received")}[2m])) * 8`),
    most("container_cpu_usage_seconds_total"),
    most("container_fs_reads_bytes_total", ',namespace!="longhorn-system"'), most("container_fs_writes_bytes_total", ',namespace!="longhorn-system"'),
    prom(CI_BUSY), prom(CI_IDLE)
  ]);
  if (!info.length || !cpu.length) throw new Error("no node metrics");
  const at = (rs: Sample[], n: {ip: string}) => { const r = rs.find(x => ip(x.metric) === n.ip); return r ? +r.value[1] : null; };
  const lead = (rs: Sample[], n: {name: string}) => { const r = rs.find(x => x.metric.node === n.name); return r && {ns:r.metric.namespace, v:+r.value[1]}; };
  const nodes: Node[] = info.map(r => ({name:r.metric.node, ip:r.metric.internal_ip})).sort((a,b) => a.ip.localeCompare(b.ip))
    .map(n => ({...n, cpu:at(cpu, n), wait:at(wait, n), net:at(net, n), disk:at(disk, n), cores:lead(cores, n), reads:lead(reads, n), writes:lead(writes, n)}));

  const jobs: Record<string, JobRun> = {}, id = (m: Record<string, string>) => `${m.namespace}/${m.job_name}`;
  for (const r of start) jobs[id(r.metric)] = {ns:r.metric.namespace, name:r.metric.job_name, start:+r.value[1]};
  const set = (rs: Sample[], f: (j: JobRun, r: Sample) => void) => rs.forEach(r => { const j = jobs[id(r.metric)]; if (j) f(j, r); });
  set(owner, (j, r) => { if (r.metric.owner_name) j.name = r.metric.owner_name; });
  set(done, (j, r) => { j.end = +r.value[1]; });
  set(failed, j => { j.failed = true; });
  set(active, j => { j.active = !j.end && !j.failed; });
  const groups: Record<string, Group> = {};
  for (const j of Object.values(jobs)) (groups[`${j.ns}/${j.name}`] ||= {id:`${j.ns}/${j.name}`, label:label(j.ns, j.name), name:j.name, runs:[], routine:false}).runs.push(j);
  for (const g of Object.values(groups)){
    g.runs.sort((a,b) => a.start - b.start);
    g.routine = g.runs.length > ROUTINE;
    g.usual = g.runs.filter(r => r.end).map(r => r.end! - r.start).at(-1);
  }
  return {
    nodes, wan:line[0] ? +line[0].value[1] : null, groups:Object.values(groups),
    top: top.map(r => ({ns:r.metric.namespace, cores:+r.value[1]})).sort((a,b) => b.cores - a.cores),
    rebuild: rebuild.map(r => ({pvc:r.metric.pvc, pct:+r.value[1]})),
    restore: restore.map(r => ({volume:r.metric.volume, pct:+r.value[1]})),
    rollout: rollout.map(r => ({name:r.metric.deployment, stuck:r.metric.status === "false"})),
    ci: ci.map(({metric:m}) => ({pod:m.pod, node:m.node, since:+ciIdle.find(r => r.metric.pod === m.pod)?.value[1]!})).sort((a,b) => a.pod.localeCompare(b.pod)),
    backups: backups.map(r => +r.value[1])
  };
}
export async function loadCpu(): Promise<Record<string, Point[]>>{
  const end = Math.floor(now()/300)*300;
  const j = await getJSON(`/api/prom/query_range?query=${encodeURIComponent(CPU)}&start=${end-DAY}&end=${end}&step=300`);
  return Object.fromEntries(j.data.result.map((s: Sample) => [ip(s.metric), s.values.map(([t,v]): Point => [t,+v])]));
}
// SABnzbd's queue and history, as it sends them: the parts this site reads.
export interface Slot { nzo_id?: string; filename: string; status: string; percentage: string; timeleft: string }
export interface Queue { status: string; kbpersec: string; noofslots: number; slots: Slot[] }
export interface Finished { nzo_id?: string; name: string; status: string; action_line?: string; bytes: number; completed: number; fail_message?: string }
export interface Downloads { queue: Queue; moving: boolean; done: Finished[]; unpacking: Finished[] }
export async function loadDownloads(): Promise<Downloads>{
  const [q, h] = await Promise.all([getJSON("/api/downloads"), getJSON("/api/unpacking")]);
  if (!q.queue || !h.history) throw new Error(q.error || h.error || "unexpected answer");
  return {queue:q.queue, moving:q.queue.status === "Downloading", done:h.history.slots.filter((s: Finished) => ["Completed","Failed"].includes(s.status)), unpacking:h.history.slots.filter((s: Finished) => !["Completed","Failed"].includes(s.status))};
}
// A Jellyfin session and what it plays, as Jellyfin sends them: the parts this site reads.
export interface Playing { Id: string; Name: string; Type?: string; SeriesName?: string; SeriesId?: string; AlbumId?: string; IndexNumber?: number; ParentIndexNumber?: number; RunTimeTicks?: number; Width?: number; MediaStreams?: {Type: string; Index: number; BitRate?: number}[] }
export interface Session {
  Id: string; UserName?: string; DeviceName?: string; Client?: string; NowPlayingItem: Playing;
  PlayState?: {IsPaused?: boolean; PlayMethod?: string; PositionTicks?: number; AudioStreamIndex?: number};
  TranscodingInfo?: {IsVideoDirect?: boolean; IsAudioDirect?: boolean; Width?: number; Bitrate?: number};
}
export const loadWatching = async (): Promise<Session[]> => (await getJSON<Session[]>("/api/watching")).filter(s => s.NowPlayingItem);

// Pods name images loosely (nginx:1.30); the cache stores docker.io/library/nginx.
function repoOf(image: string){
  const i = image.split("@")[0].replace(/:[^/:]*$/, "");
  if (!i.includes("/")) return "docker.io/library/" + i;
  return /[.:]/.test(i.split("/")[0]) ? i : "docker.io/" + i;
}
export interface CachedImage { repo: string; bytes: number; pulls: number; used: boolean }
export interface ImageCache { images: CachedImage[]; total: number; missing: string[] }
export async function loadCache(): Promise<ImageCache>{
  const [up, size, pulls, used] = await Promise.all([
    prom('max(up{instance="10.10.0.203:5000"})'), prom("max by (repo)(zot_repo_storage_bytes) > 0"),
    prom("sum by (repo)(increase(zot_repo_downloads_total[24h]))"),
    prom('max by (image, image_spec)({__name__=~"kube_pod_(init_)?container_info"})')
  ]);
  const use = new Set(used.map(r => repoOf(r.metric.image_spec || r.metric.image)));
  const got: Record<string, number> = Object.fromEntries(pulls.map(r => [r.metric.repo, Math.round(+r.value[1])]));
  const images = size.map(r => ({repo:r.metric.repo, bytes:+r.value[1], pulls:got[r.metric.repo] || 0, used:use.has(r.metric.repo)}))
    .sort((a,b) => b.bytes - a.bytes);
  if (!images.length || up[0]?.value[1] !== "1") throw new Error("the cache is not answering");
  const have = new Set(images.map(i => i.repo));
  return {images, total:images.reduce((a,i) => a + i.bytes, 0), missing:[...use].filter(u => !have.has(u)).sort()};
}

// ---------- deployments ----------
// Flux keeps no dates, so a change went live when Prometheus first saw its revision.
export const sha = (r?: string) => (r || "").split(":").at(-1)!;
// git and each chart are the labels of gotk_resource_info.
export interface Flux { git: Record<string, string>; seen: Record<string, number>; charts: Record<string, string>[] }
export async function loadFlux(): Promise<Flux>{
  const parts = await prom("gotk_resource_info"), git = parts.find(r => r.metric.customresource_kind === "Kustomization")?.metric;
  if (!git) throw new Error("No Flux metrics");
  // A week of history is slow to read, and only changes when a new revision goes live.
  let seen = known(flux)?.seen;
  if (!seen || !(sha(git.revision) in seen)) seen = Object.fromEntries((await prom('min by (revision)(min_over_time(timestamp(gotk_resource_info{customresource_kind="Kustomization",revision!=""})[7d:1m]))')).map(r => [sha(r.metric.revision), +r.value[1]]));
  return {git, seen,
    charts:parts.map(r => r.metric).filter(m => m.customresource_kind === "HelmRelease").sort((a,b) => +(a.ready === "True") - +(b.ready === "True") || (b.deployed || "").localeCompare(a.deployed || ""))};
}
export const BY_HAND = "Deployed by hand";
export interface Kind { name: string; color: string; icon: IconName }
export interface Commit { sha: string; title: string; local: boolean; at: number; url: string; about: string; text: string; kind: Kind; icon: IconName | "" }
// Checked in this order. By hand wins, whatever the title says.
export const KINDS = ([[BY_HAND, "#b57bee", "hand", c => c.local], ["New", "#338ced", "spark", c => /^feat/.test(c.title)], ["Fix", "#e76624", "wrench", c => /^fix/.test(c.title)], ["Upkeep", "#8a94a3", "cycle", () => true]] as [string, string, IconName, (c: {local: boolean; title: string}) => boolean][])
  .map(([name, color, icon, is]) => ({name, color, icon, is}));
// wira360's scripts/deploy-local.sh skips the pull request and CI, but still commits here and names itself
// in the message, for a rollback too. A kubectl apply leaves no commit, so it cannot be shown.
const LOCAL = /\bscripts\/deploy-local\.sh\b/;
interface GitCommit { sha: string; parents: {sha: string}[]; commit: {message: string; committer: {date: string}} }
export async function loadCommits(): Promise<Commit[]>{
  const all = await getJSON<GitCommit[]>("/api/commits"), by: Record<string, GitCommit | undefined> = Object.fromEntries(all.map(c => [c.sha, c])), out: Commit[] = [];
  // Follow main itself: the commits inside a merged branch were never deployed one by one.
  for (let c: GitCommit | undefined = all[0]; c; c = by[c.parents[0]?.sha ?? ""]){
    const [first, , body] = c.commit.message.split("\n"), merge = first.match(/^Merge pull request #(\d+)/);
    const [, title, pr] = merge ? ["", body || first, merge[1]] : first.match(/^(.*?)(?: \(#(\d+)\))?$/)!;
    const local = /^chore\(wira360\): /.test(first) && LOCAL.test(c.commit.message);
    const o = {sha:c.sha, title:local ? title.replace(/ \(local\)$/, "") : title, local, at:Date.parse(c.commit.committer.date) / 1000, url:`https://github.com/eduuh/homelab/${pr ? `pull/${pr}` : `commit/${c.sha}`}`};
    // "feat(activity): filter the dots" reads as "Filter the dots", about activity.
    const [, about, text] = o.title.match(/^\w+(?:\(([^)]*)\))?!?: (.+)$/) || ["", "", o.title];
    // "deploy sha-b8c4206" about mt5 reads as "Deploy mt5", about b8c4206.
    const ship = text.match(/^deploy (?:(\S+) )?sha-(\w{7})\w*(.*)$/i), what = ship?.[1] || about;
    // The store keeps plain data, so a kind goes in without its test.
    const {name, color, icon} = KINDS.find(k => k.is(o))!;
    out.push({...o, about:ship && what ? ship[2] : about || "homelab", text:ship && what ? `Deploy ${what}${ship[3]}` : text[0] ? text[0].toUpperCase() + text.slice(1) : o.title, kind:{name, color, icon}, icon:/^deploy /i.test(text) && !local ? "ship" : ""});
  }
  return out;
}
// How many pull requests were merged today and yesterday, by repo. A day is Nairobi's, as in nginx. GitHub gives 100
// at a time and at most 1000, so past that the repos add up to less than the total.
export interface Merged { today: number; yesterday: number; repos: {name: string; today: number; yesterday: number}[] }
const nairobi = (t: number) => new Date((t + 3 * 3600) * 1000).toISOString().slice(0, 10);
async function mergedOn(day: string){
  const first = await getJSON(`/api/merged/${day}/1`), pages = Math.min(10, Math.ceil(first.total_count / 100));
  const rest = await Promise.all(Array.from({length:Math.max(0, pages - 1)}, (_, i) => getJSON(`/api/merged/${day}/${i + 2}`)));
  return {total:first.total_count as number, repos:[first, ...rest].flatMap(p => p.items).map((i: {repository_url: string}) => i.repository_url.split("/").at(-1)!)};
}
export async function loadMerged(): Promise<Merged>{
  const [today, yesterday] = await Promise.all([now(), now() - DAY].map(t => mergedOn(nairobi(t)))), by: Record<string, Merged["repos"][number]> = {};
  for (const [key, day] of [["today", today], ["yesterday", yesterday]] as const) for (const r of day.repos) (by[r] ||= {name:r, today:0, yesterday:0})[key]++;
  return {today:today.total, yesterday:yesterday.total, repos:Object.values(by).sort((a,b) => b.today - a.today || b.yesterday - a.yesterday || a.name.localeCompare(b.name))};
}
const liveAt = (s: ActivityState) => s.commits ? s.commits.findIndex(c => c.sha === sha(s.flux!.git.revision)) : -1;
// Kubernetes' reasons are single words, like BuildFailed.
const plain = (r?: string) => (r || "unknown reason").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
export const stuckChange = (git: Record<string, string>) => git.ready === "False" ? `The latest change is not applied: ${plain(git.reason)}` : "";
export interface Change extends Commit { live: boolean; note: string; cls: string }
// Every change with where it stands: [note, class].
export function changes(s: ActivityState): Change[]{
  if (!s.flux || !s.commits) return [];
  const {git, seen} = s.flux, live = liveAt(s);
  const stand = (c: Commit, i: number) => {
    if (i === live) return [`Live${seen[c.sha] ? `, ${ago(seen[c.sha])}` : ""}`, "good"];
    if (i < live) return git.ready === "False" ? [`Not applied: ${plain(git.reason)}`, "bad"] : git.ready === "Unknown" ? ["Deploying now", "good"] : ["Waiting to deploy", "wait"];
    return [seen[c.sha] ? `Deployed${c.local ? " by hand" : ""} ${ago(seen[c.sha])}` : live < 0 ? `${c.local ? "Pushed" : "Merged"} ${ago(c.at)}` : "Deployed", ""];
  };
  return s.commits.map((c, i) => { const [note, cls] = stand(c, i); return {...c, live:i === live, note, cls}; });
}
export function chartState(c: Record<string, string>){
  return c.ready === "False" ? ["fail", `Failed: ${plain(c.reason)}`] : c.ready !== "True" ? ["wait", "Deploying now"] : ["", c.deployed ? `Updated ${ago(Date.parse(c.deployed) / 1000)}` : "Ready"];
}

export interface Deploy { id: number; title: string; sha: string; url: string; at: number; end: number; status: string }
interface WorkflowRun { id: number; name: string; event: string; display_title: string; head_commit?: {message?: string}; head_sha: string; html_url: string; created_at: string; updated_at: string; status: string; conclusion: string }
// What a run is for. A merge's own title only names the branch; the pull request's title is the paragraph after it.
function titleOf(r: WorkflowRun){
  if (r.event !== "push") return r.display_title;
  const [first, second] = (r.head_commit?.message || r.display_title).split(/\n+/), pr = first.match(/^Merge pull request (#\d+)/)?.[1];
  return `${r.name}: ${/^Merge /.test(first) && second ? `${second}${pr ? ` (${pr})` : ""}` : first}`;
}
export async function loadRuns(): Promise<Deploy[]>{
  const both = await Promise.all(["images", "content", "promote"].map(w => getJSON<{workflow_runs: WorkflowRun[]}>(`/api/deploys/${w}`)));
  return both.flatMap(r => r.workflow_runs).map(r => ({id:r.id, title:titleOf(r), sha:r.head_sha, url:r.html_url, at:Date.parse(r.created_at) / 1000,
    end:Date.parse(r.updated_at) / 1000, status:r.status === "completed" ? r.conclusion : r.status === "in_progress" ? "running" : "queued"})).sort((a,b) => b.at - a.at);
}
// mt5 is private and this page has no token for it.
const JOB_REPOS = ["homelab", "keyflow", "workspan", "wira360"];
export interface RunnerJob { what: string; step: string; url: string }
// The job each busy runner is on, by the runner's name, which no two repos share. A release also says what it
// releases; pull requests never run on a release runner. Only the repos of busy runners are asked.
export async function loadJobs(): Promise<Record<string, RunnerJob>>{
  const out: Record<string, RunnerJob> = {}, busy = new Set((await need(cluster).then(p => p.ci, (): Prom["ci"] => [])).map(r => ciRepo(r.pod)));
  await Promise.all(JOB_REPOS.filter(r => busy.has(r)).map(async repo => Promise.all((await getJSON<{workflow_runs: WorkflowRun[]}>(`/api/jobs/${repo}`)).workflow_runs.map(async r => {
    const what = repo !== "wira360" || r.event === "pull_request" ? "" : titleOf(r);
    for (const j of (await getJSON<{jobs: {status: string; runner_name: string; name: string; html_url: string}[]}>(`/api/jobs/${repo}/${r.id}`)).jobs) if (j.status === "in_progress") out[j.runner_name] = {what, step:j.name, url:j.html_url};
  }))));
  return out;
}
// The sites Cloudflare serves to the public only when someone promotes the homelab's build.
export const PROMOTED: Record<string, string> = {"personal-web":"work.eduuh.com"};
// Content Release puts these on Cloudflare right after it pins the same build in the homelab, so a deploy updates both.
export const RELEASED: Record<string, string> = {"blog-web":"eduuh.com"};
export interface Build { tag: string; local: boolean }
export interface Builds { apps: Record<string, Build[]>; main: string | null }
// Which build of each the homelab runs, and wira360's newest commit on main. Two builds at once means it is changing over.
export async function loadBuilds(): Promise<Builds>{
  // Without main, which the token may not be allowed to read, the card shows every build by its sha.
  const [rows, main] = await Promise.all([prom(`count by (image_spec)(kube_pod_container_info{image_spec=~".*/(${Object.keys({...PROMOTED, ...RELEASED}).join("|")}):.+"})`),
    getJSON<{object: {sha: string}}>("/api/main").then(r => r.object.sha).catch(() => null)]), apps: Record<string, Build[]> = {};
  for (const {metric} of rows){ const [, host, app, tag] = metric.image_spec.match(/^([^/]+)\/(?:.*\/)?([a-z-]+):([^@]+)/)!; (apps[app] ||= []).push({tag, local:host !== "ghcr.io"}); }
  return {apps, main};
}

// ---------- running now ----------
// iowait counts any storage, and Longhorn's is often on another machine, so say "disk" only when the drive is busy.
export const stuck = (n: Node) => (n.net ?? 0) >= FULL ? "network" : !((n.wait ?? 0) >= STORAGE_WAIT) ? "" : (n.disk ?? 0) >= FULL ? "disk" : "storage";
export const mood = (n: Node) => n.cpu == null ? "No data" : stuck(n) ? {network:"Network is full", disk:"Waiting on disk", storage:"Waiting on storage"}[stuck(n) as "network" | "disk" | "storage"] :
  n.cpu >= VERY_BUSY ? "Flat out" : n.cpu >= BUSY ? "Working hard" : n.cpu >= 25 ? "Working" : "Relaxed";

// One line of the Running now card, and what the scene needs to know of it.
export interface Item {
  id?: string; name: string; full?: string; right?: string; sub?: string; icon: IconName; href?: string; pct?: number; guess?: boolean; bad?: boolean;
  backup?: string; rebuild?: boolean; download?: boolean; busy?: boolean; wait?: boolean; queued?: boolean; idle?: boolean;
}
// A failed deployment is not running: the Deployments card and an alert report it.
function deploying(s: ActivityState){
  if (!s.flux) return [];
  const {git, charts} = s.flux, busy = git.ready === "Unknown", next = git.ready === "False" ? [] : (s.commits || []).slice(0, Math.max(0, liveAt(s)));
  const out: Item[] = next.map(c => ({name:c.text, right:`${c.local ? `${BY_HAND}, pushed` : "Merged"} ${ago(c.at)}`, icon:"git", queued:!busy, wait:!busy, sub:busy ? "Deploying now" : ""}));
  if (busy && !out.length) out.push({name:"Changes from git", icon:"git", sub:"Deploying now"});
  for (const c of charts) if (c.ready === "Unknown") out.push({name:`Helm chart ${c.name}`, icon:"box", sub:"Updating now"});
  return out;
}
// "longhorn-system" is Longhorn.
export const app = (ns: string) => { const n = ns.replace(/^kube-system$/, "kubernetes").replace(/-system$/, ""); return n[0].toUpperCase() + n.slice(1); };
// "The.Long.Winter.S02E04.1080p.WEB-DL" is The Long Winter S02E04, and a whole season ends at S02. Any other name stays as it is.
// SABnzbd counts in KiB a second; the rest of the site shows traffic in Mbps.
export const pace = (q: {kbpersec: number | string}) => mbps(+q.kbpersec * 1024 * 8);
export const release = (n: string) => { const m = n.match(/^(.+?)[. _]\(?(S\d+(?:E\d+)?|(?:19|20)\d\d)\b/i); return m ? `${m[1].replace(/[._]/g, " ")} ${m[2]}` : n; };
// SABnzbd says 0:04:10.
export const left = (t: string) => /^\d+:\d+:\d+$/.test(t) ? dur(t.split(":").reduce((a,b) => a * 60 + +b, 0)) : t;
// Names the app behind a busy machine, for work that no job, copy or download above accounts for.
function busyWith(n: Node){
  if (!stuck(n)) return (n.cpu ?? 0) >= BUSY && n.cores ? `${app(n.cores.ns)} is using ${n.cores.v.toFixed(1)} CPU cores` : "";
  const [l, verb] = (n.reads?.v || 0) >= (n.writes?.v || 0) ? [n.reads, "reading"] as const : [n.writes, "writing"] as const;
  return l && l.v >= 10e6 ? `${app(l.ns)} is ${verb} ${big(l.v)} a second` : "";
}
export function running(s: ActivityState){
  const out: Item[] = [], p = s.prom, d = s.downloads;
  for (const g of p?.groups || []){
    if (g.routine) continue;
    for (const r of g.runs.filter(r => r.active)){
      const el = now() - r.start, it: Item = {name:g.label, right:`Running for ${dur(el)}`, icon:kind(g.name)}, saved = p!.backups;
      if (g.name === "daily-backup" && saved.length){
        const n = saved.filter(t => t >= r.start).length;
        it.pct = 100 * n / saved.length; it.backup = `${n} of ${saved.length} saved`; it.sub = `${n} of ${saved.length} volumes backed up`;
      } else if (g.usual){
        it.guess = true; it.pct = Math.min(95, 100 * el / g.usual);
        it.sub = el > g.usual * 1.2 ? `Taking longer than last time (${dur(g.usual)})` : `Estimate: last run took ${dur(g.usual)}`;
      } else it.sub = "No earlier run to compare with";
      out.push(it);
    }
  }
  // Back-to-back jobs look like one, so this is how long the runner has been busy, not one job's time.
  for (const r of p?.ci || []){
    const job = s.jobs?.[ciRunner(r.pod)];
    out.push({id:r.pod, name:`${job?.what || ciName(r.pod)} · ${machine(r.node)}`, right:r.since ? `Busy for ${dur(now() - r.since)}` : "", icon:/release/.test(r.pod) ? "ship" : "code", sub:job?.what ? `wira360 · ${job.step}` : "GitHub Actions", href:job?.url || runsLink(ciRepo(r.pod))});
  }
  for (const r of p?.rebuild || []) out.push({name:`Rebuilding ${r.pvc}`, icon:"copy", rebuild:true, pct:r.pct, sub:"Making another copy of this volume"});
  for (const r of p?.restore || []) out.push({name:`Restoring ${r.volume}`, icon:"back", pct:r.pct, sub:"Copying this volume back from its backup"});
  out.push(...deploying(s));
  for (const r of p?.rollout || []) out.push({name:`Updating ${r.name}`, icon:/-web$/.test(r.name) ? "web" : "box", bad:r.stuck, sub:r.stuck ? "The new version is not starting" : "Starting the new version"});
  for (const x of d?.unpacking || []) out.push({name:release(x.name), full:x.name, right:x.status, icon:"box", sub:x.action_line || "Download finished, processing"});
  if (d?.moving){
    const x = d.queue.slots.find(x => x.status === "Downloading"), rest = d.queue.noofslots - 1;
    if (x) out.push({name:release(x.filename), full:x.filename, icon:"down", pct:+x.percentage, download:true,
      sub:`Downloading at ${pace(d.queue)}, ${left(x.timeleft)} left${rest > 0 ? `, ${rest} more queued` : ""}`});
  }
  for (const n of p?.nodes || []){
    if (!stuck(n) && n.cores?.ns === "ci-runner" && p!.ci.some(r => r.node === n.name)) continue;   // listed above by repo
    const sub = busyWith(n) || (!out.length && (stuck(n) || (n.cpu ?? 0) >= BUSY) ? "No single app stands out" : "");
    if (sub) out.push({name:machine(n.name), busy:true, wait:!!stuck(n), icon:({"":"chip", network:"web"} as Record<string, IconName>)[stuck(n)] || "drive", sub});
  }
  return out;
}
export function lastDone(p: Prom){
  const l = p.groups.filter(g => !g.routine).flatMap(g => g.runs.filter(r => r.end).map(r => ({label:g.label, end:r.end!}))).sort((a,b) => b.end - a.end)[0];
  return l ? `Last to finish: ${l.label}, ${ago(l.end)}` : "";
}
// The change that is live now, and since when.
export function lastDeploy(s: ActivityState){
  const c = s.flux && s.commits?.[liveAt(s)];
  return c && {...c, since:s.flux!.seen[c.sha]};
}
// What went wrong and has not been put right since: [text, the view that explains it]. The page leads with these.
export function trouble(s: ActivityState){
  const out: [string, string][] = [];
  if (s.flux){
    if (stuckChange(s.flux.git)) out.push([stuckChange(s.flux.git), "changes"]);
    for (const c of s.flux.charts) if (c.ready === "False") out.push([`Helm chart ${c.name} failed`, "changes"]);
  }
  for (const r of s.prom?.rollout || []) if (r.stuck) out.push([`The new version of ${r.name} is not starting`, "now"]);
  for (const g of jobsSince(s.prom, now() - DAY)) if (g.runs.at(-1)!.failed) out.push([`${g.label} failed, ${ago(g.runs.at(-1)!.start)}`, "day"]);
  return out;
}
// The colour of the sky follows the load only. What went wrong is said by the alerts, in red.
export function headline(s: ActivityState, items: Item[]){
  const p = s.prom;
  if (s.errors.Prometheus) return {cls:"lost", title:"Unknown", why:p ? "Showing the last data received" : ""};
  if (!p) return {cls:"lost", title:"Loading…", why:""};
  const hot = p.nodes.filter(n => n.cpu != null).sort((a,b) => b.cpu! - a.cpu!)[0], heat = hot?.cpu ?? 0, slow = p.nodes.find(stuck), why = [], jobs = items.filter(i => !i.busy && !i.queued);
  const stuckOn = slow && `${machine(slow.name)} ${{network:"is using its whole network link", disk:"is waiting on its disk", storage:"is waiting on storage"}[stuck(slow) as "network" | "disk" | "storage"]}`;
  const playing = (s.watching || []).filter(w => !w.PlayState?.IsPaused), people = new Set(playing.map(w => w.UserName || w.DeviceName)).size;
  const [cls, title] = heat >= VERY_BUSY ? ["very","Very busy"] : heat >= BUSY || slow ? ["busy","Busy"] : jobs.length || playing.length ? ["working","Working"] : ["quiet","Quiet"];
  if (jobs.length) why.push(jobs.length === 1 ? jobs[0].name : `${jobs.length} things running`);
  if (people) why.push(`${people} ${people === 1 ? "person" : "people"} watching Jellyfin`);
  // The machines are listed below with their figures, so this is only for when there is nothing else to say.
  if (hot && !why.length) why.push(stuckOn || (heat < 25 ? `No machine is above ${Math.ceil(heat)}% CPU` : `${machine(hot.name)} is at ${Math.round(heat)}% CPU`));
  return {cls, title, why:why.join(" · ")};
}

// ---------- last 24 hours ----------
// Failed first, then running, then the latest.
const rank = (g: Group) => g.runs.at(-1)!.failed ? 2 : g.runs.at(-1)!.active ? 1 : 0;
export const jobsSince = (p: Prom | null | undefined, t0: number) => (p?.groups || []).filter(g => !g.routine)
  .map(g => ({...g, runs:g.runs.filter(r => r.start > t0)})).filter(g => g.runs.length)
  .sort((a,b) => rank(b) - rank(a) || b.runs.at(-1)!.start - a.runs.at(-1)!.start);
export const endOf = (r: JobRun) => r.end || (r.active ? now() : r.start);
export const outcome = (r: JobRun) => r.failed ? "Failed" : r.active ? `Running for ${dur(now() - r.start)}` : r.end ? `Took ${dur(r.end - r.start)}` : "Outcome unknown";

// "LonghornVolumeDegraded" reads as Longhorn volume degraded; an abbreviation such as CPU stays one.
export const words = (n: string) => n.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" ").map((w, i) => i && !/^[A-Z]{2,}$/.test(w) ? w.toLowerCase() : w).join(" ");
// The summary. A volume's 40-character id gives way to the name of its claim, or to its first part.
export const alertTitle = (a: {annotations: {summary?: string; description?: string}; labels: {alertname: string; pvc?: string}}) => (a.annotations.summary || a.annotations.description || words(a.labels.alertname)).replace(/\b(pvc-[0-9a-f]{8})-[0-9a-f-]{27}\b/g, (_, short) => a.labels.pvc || short);

// ---------- sources ----------
// Jellyfin and SABnzbd are the Media page's too, so each is asked once for both, and often only while it is busy.
const LIVELY = 5000, IDLE = 15000;
export const jellyfin = source("jellyfin", "Jellyfin", loadWatching, s => s?.length ? LIVELY : IDLE);
export const sabnzbd = source("sabnzbd", "SABnzbd", loadDownloads, d => d?.moving || d?.unpacking.length ? LIVELY : IDLE);
// Prometheus reads its targets every 30 s, so asking more often gives the same figures.
const cluster = source("activity-prom", "Prometheus", loadProm, 30000), flux = source("activity-flux", "Flux", loadFlux, 30000);
export const activity = page(["now", "changes", "day", "images"], {
  prom: cluster,
  cpu: source("activity-cpu", "CPU history", loadCpu, 60000),
  downloads: sabnzbd,
  watching: jellyfin,
  flux,
  commits: source("activity-commits", "GitHub", loadCommits, 60000),
  merged: source("activity-merged", "GitHub pull requests", loadMerged, 120000),
  cache: source("activity-cache", "Image cache", loadCache, 60000),
  runs: source("activity-runs", "GitHub Actions", loadRuns, 30000),
  jobs: source("activity-jobs", "GitHub Actions jobs", loadJobs, 15000),
  builds: source("activity-builds", "App versions", loadBuilds, 60000),
}, {cpu: "day", merged: "changes", runs: "changes", builds: "changes"});
export type ActivityState = Data<typeof activity["sources"]>;
