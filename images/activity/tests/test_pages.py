"""Open each activity page in headless Chrome with canned answers and check what it draws.

Runs the built app: `npm run build` in images/activity first. The compiler catches a
missing name; only a browser shows what a page does with the answers it gets.
"""
import concurrent.futures
import functools
import http.server
import json
import pathlib
import re
import shutil
import subprocess
import tempfile
import threading
import unittest

APP = pathlib.Path(__file__).resolve().parent.parent
SITE, SRC = APP / "dist", APP / "src"
CLUSTER = APP.parent.parent / "cluster" / "apps"
PAGES = ["/", "/apps", "/media", "/firewall", "/health"]
CHROME = next((p for p in map(shutil.which, ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) if p), None)

# Runs before the page's own scripts. Every request gets an empty answer of the right
# kind, so loaders run to the end or fail the way they do when a source is down.
STUB = r"""<script>
const fail = m => { document.documentElement.dataset.jserr = (document.documentElement.dataset.jserr || "") + m + " | "; };
addEventListener("error", e => fail(`${e.message} (line ${e.lineno})`));
addEventListener("unhandledrejection", e => fail(String(e.reason)));
// The page joins the queries it asks together (prom in site.ts). They are taken apart here, so that every stub, also
// one set later, answers a query at a time.
const SENT = [];
let stub;
Object.defineProperty(window, "fetch", {set:f => { stub = f; }, get:() => { const answer = stub; return async (url, o) => {
  const parts = decodeURIComponent(String(url).split("/api/prom/query?query=")[1] || "").split(/ or (?=label_replace\()/).map(p => p.match(/^label_replace\((.*), "nth_query", "(\d+)", "", ""\)$/s));
  if (!parts[0]) return answer(url, o);
  const rows = await Promise.all(parts.map(async ([, q, n]) => (await (await answer("/api/prom/query?query=" + encodeURIComponent(q))).json()).data.result.map(r => ({...r, metric:{...r.metric, nth_query:n}}))));
  return {ok:true, status:200, type:"basic", json:async () => ({status:"success", data:{result:rows.flat()}})};
}; }});
window.fetch = async url => {
  const body = url.includes("/api/prom/") ? {status:"success", data:{result:[]}} : url.endsWith("/apps.json") ? APPS
    : /\/api\/(deploys|jobs)/.test(url) ? {workflow_runs:[]} : url.includes("/api/merged/") ? {total_count:0, items:[]} : /\/api\/(alerts|commits|watching|upcoming)/.test(url) ? [] : {};
  return {ok:true, status:200, type:"basic", json:async () => body};
};
const APPS = %s;
</script>"""

# Newest first, as GitHub sends them: a deploy by hand, a rollback by hand, a CI deploy,
# and a change that only mentions the script.
MESSAGES = [
    "chore(wira360): deploy sha-aaaaaaa from feat/x (local)\n\nBuilt locally from feat/x (aaaaaaa) by scripts/deploy-local.sh.",
    "chore(wira360): roll back forge-api-host to sha-bbbbbbb\n\nLocal rollback of 1 by scripts/deploy-local.sh --rollback-migrations.",
    "chore(wira360): deploy sha-ccccccc\n\nBuilt by https://github.com/eduuh/wira360/actions/runs/1",
    "feat(registry): private registry\n\nFor images built by scripts/deploy-local.sh.",
]


def with_commits(html):
    """The page with MESSAGES as the commits on main, the newest one live."""
    commits = [{"sha": f"c{i}", "parents": [{"sha": f"c{i + 1}"}], "commit": {"message": m, "committer": {}}}
               for i, m in enumerate(MESSAGES)]
    flux = [{"metric": {"customresource_kind": "Kustomization", "ready": "True", "revision": "main@sha1:c0"}, "value": [0, "1"]}]
    answers = f"""<script>
const COMMITS = {json.dumps(commits)}, FLUX = {json.dumps(flux)}, empty = window.fetch;
COMMITS.forEach((c, i) => {{ c.commit.committer.date = new Date(Date.now() - (i + 1) * 36e5).toISOString(); }});
window.fetch = async url => {{
  const body = url.includes("/api/commits") ? COMMITS : url.endsWith("query=gotk_resource_info") ? {{status:"success", data:{{result:FLUX}}}} : null;
  return body ? {{ok:true, status:200, type:"basic", json:async () => body}} : empty(url);
}};
</script>"""
    return html.replace("</script>", "</script>" + answers, 1)


def with_ci(html):
    """The page with an idle-looking desktop where homelab's runner and wira360's release runner have a job, and one on the ThinkPad."""
    node = "intel-w-desktop"
    answers = f"""<script>
const quiet = window.fetch, row = (metric, v) => ({{metric, value:[0, String(v)]}}), ago10 = Date.now() / 1000 - 600;
window.fetch = async url => {{
  const q = decodeURIComponent(url.split("query=")[1] || "");
  const rows = q.includes("container_processes") ? (q.includes("[6h:") ? ["repo-runner-2"] : ["repo-runner-2", "wira360-ci-thinkpad-549bc76595-c5nts", "wira360-release-5947f9b46f-7wmgw"])
      .map(pod => row({{pod, node:pod.includes("thinkpad") ? "intel-w-lenovothinkpad" : "{node}"}}, q.includes("[6h:") ? ago10 : 9))
    : q.includes("kube_node_info") ? [row({{node:"{node}", internal_ip:"10.10.0.201"}}, 1)]
    : q.startsWith("100 * avg") && !q.includes('"iowait"') ? [row({{instance:"10.10.0.201:9100"}}, 40)] : null;
  const job = (runner_name, status, html_url) => ({{runner_name, status, html_url}});
  const github = {{"/api/jobs/homelab":{{workflow_runs:[{{id:7}}]}}, "/api/jobs/wira360":{{workflow_runs:[{{id:8, event:"pull_request"}}]}},
    "/api/jobs/homelab/7":{{jobs:[job("cluster-2", "completed", "https://github.com/old"), job("cluster-2", "in_progress", "https://github.com/homelab-job"), job("cluster-2", "completed", "https://github.com/old")]}},
    "/api/jobs/wira360/8":{{jobs:[job("wira360-cluster-ci-thinkpad", "in_progress", "https://github.com/thinkpad-job")]}}}}[url];
  if (github) return {{ok:true, status:200, type:"basic", json:async () => github}};
  return rows ? {{ok:true, status:200, type:"basic", json:async () => ({{status:"success", data:{{result:rows}}}})}} : quiet(url);
}};
</script>"""
    return html.replace("</script>", "</script>" + answers, 1)


def standalone():
    """The app with the stub in front of its own script. Which page it shows is the address run() opens."""
    html = (SITE / "index.html").read_text()
    stub = STUB % (CLUSTER / "activity" / "apps.json").read_text()
    return html.replace("<script", stub + "<script", 1)


# Headless Chrome's window is narrow enough for the phone layout, which shows one part of the page at a time.
CHANGES = "?view=changes"


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_head(self):
        # Every address without a file is the app's, as in nginx.
        if not pathlib.Path(self.translate_path(self.path)).is_file():
            self.path = "/page.html"
        return super().send_head()


class Server(http.server.ThreadingHTTPServer):
    # The default queue of 5 refuses some of the files when Chrome asks for them all at once.
    request_queue_size = 64


def run(html, query="", page="/", budget=8000):
    """Chrome's view of the page after eight seconds, or budget ms, of its own clock. Served, as a browser loads no module from a file."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        root = pathlib.Path(tmp, "site")
        shutil.copytree(SITE, root)
        (root / "page.html").write_text(html)
        with Server(("127.0.0.1", 0), functools.partial(Quiet, directory=root)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                return subprocess.run(
                    [CHROME, "--headless", "--no-sandbox", "--disable-gpu", f"--user-data-dir={tmp}/profile",
                     f"--virtual-time-budget={budget}", "--dump-dom", f"http://127.0.0.1:{server.server_port}{page}{query}"],
                    capture_output=True, text=True, timeout=120, check=True).stdout
            finally:
                server.shutdown()


def problems(dom):
    """Script errors, and a page that drew nothing."""
    found = re.findall(r'data-jserr="([^"]*)"', dom)
    if '<div id="page">' not in dom or '<div id="page"></div>' in dom:
        found.append("the page did not draw")
    return found


@unittest.skipUnless(CHROME, "needs Chrome or Chromium")
class Pages(unittest.TestCase):
    def test_pages_run_without_script_errors(self):
        for page in PAGES:
            with self.subTest(page=page):
                self.assertEqual(problems(run(standalone(), page=page)), [])

    def test_deploys_by_hand_are_marked(self):
        dom = run(with_commits(standalone()), CHANGES)
        self.assertEqual(problems(dom), [])
        dom = re.sub(r"<script>.*?</script>", "", dom, flags=re.S)   # the script holds the row's template
        rows = re.findall(r'<a class="dep".*?</a>', dom)
        self.assertEqual(["Deployed by hand" in r for r in rows], [True, True, False, False])
        self.assertEqual(len(re.findall(r'<a class="dot [^"]*\blocal\b', dom)), 2)

    def test_the_legend_filters_the_dots(self):
        # Of MESSAGES two are by hand, one is upkeep and one is new; the newest, by hand, is live.
        cases = [(["New"], 1), (["New", "Upkeep"], 2), (["Live now"], 1), (["Fix"], 0), (["New", "New"], 4)]

        def after(clicks):
            # Waits for the legend, then clicks one name at a time so each click sees the last one's redraw.
            click = f"""<script>{{ const left = {json.dumps(clicks)}, next = () => {{
              const chip = document.querySelector(`.chips [data-kind="${{left[0]}}"]`);
              if (chip){{ chip.click(); left.shift(); }}
              if (left.length) setTimeout(next, 200);
            }}; next(); }}</script></body>"""
            return run(with_commits(standalone()).replace("</body>", click), CHANGES)

        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            doms = list(pool.map(after, [clicks for clicks, _ in cases]))
        for (clicks, dots), dom in zip(cases, doms):
            with self.subTest(clicks=clicks):
                self.assertEqual(problems(dom), [])
                dom = re.sub(r"<script>.*?</script>", "", dom, flags=re.S)
                self.assertEqual(len(re.findall(r'<a class="dot ', dom)), dots)
                self.assertEqual(re.findall(r'<b class="num">(\d+)</b></button>', dom), ["2", "1", "0", "1"])

    def test_ci_jobs_show_while_the_machine_is_not_busy(self):
        dom = run(with_ci(standalone()))
        self.assertEqual(problems(dom), [])
        dom = re.sub(r"<script>.*?</script>", "", dom, flags=re.S)
        self.assertEqual(re.findall(r'<div class="n" title="([^"]*)"', dom),
                         ["CI for homelab · Desktop", "CI for wira360 · ThinkPad", "Release of wira360 · Desktop"])
        self.assertEqual(len(re.findall(r"Busy for 10&nbsp;min", dom)), 1)
        # The release runner's job is not known yet, so it opens the repo's running workflows.
        self.assertEqual(re.findall(r'<a class="item opens" href="(https://github[^"]*)" target="_blank"', dom),
                         ["https://github.com/homelab-job", "https://github.com/thinkpad-job", "https://github.com/eduuh/wira360/actions?query=is%3Ain_progress"])

    def test_a_release_says_what_it_releases(self):
        for event, title, name in [("workflow_dispatch", "Promote portfolio-web sha-1234567", "Promote portfolio-web sha-1234567"),
                                   ("push", "Merge pull request #1 from x/y", "Content Release: feat: call tree (#1)")]:
            with self.subTest(event=event):
                run_ = {"id": 7, "event": event, "status": "completed", "conclusion": "success", "name": "Content Release", "display_title": title,
                        "head_commit": {"message": "Merge pull request #1 from x/y\n\nfeat: call tree"}}
                job = {"name": "publish (atlas-api)", "status": "in_progress", "runner_name": "wira360-cluster-release", "html_url": "https://github.com/release-job"}
                answers = f"""<script>{{ const quiet = window.fetch, answer = o => ({{ok:true, status:200, type:"basic", json:async () => o}});
                window.fetch = async url => url === "/api/jobs/wira360" ? answer({json.dumps({"workflow_runs": [run_]})})
                  : url === "/api/jobs/wira360/7" ? answer({json.dumps({"jobs": [job]})})
                  : url === "/api/deploys/content" ? answer({json.dumps({"workflow_runs": [run_]})}) : quiet(url); }}</script>"""
                dom = run(with_ci(standalone()).replace("</body>", answers + "</body>"), CHANGES)
                self.assertEqual(problems(dom), [])
                self.assertIn(f'title="{name} · Desktop"', dom)
                self.assertIn(f"<b>{name}</b>", dom)
                self.assertIn('title="CI for wira360 · ThinkPad"', dom)
                self.assertIn('href="https://github.com/release-job"', dom)
                self.assertIn("publish (atlas-api)", re.sub(r"<script>.*?</script>", "", dom, flags=re.S))

    def asked(self, html, query=""):
        """The addresses the page asked for in its first eight seconds."""
        spy = """<script>{ const inner = window.fetch;
        Object.defineProperty(window, "fetch", {value:async (url, o) => { SENT.push(url); document.documentElement.dataset.asked = SENT.join(" "); return inner(url, o); }}); }</script></body>"""
        dom = run(html.replace("</body>", spy), query)
        self.assertEqual(problems(dom), [])
        return re.search(r'data-asked="([^"]*)"', dom)[1].split()

    def test_an_idle_page_asks_for_little(self):
        asked = self.asked(standalone())
        # 27 queries: the figures, Flux and its history, and the image cache.
        self.assertLessEqual(len([u for u in asked if u.startswith("/api/prom/")]), 6)
        # No runner has a job, and these cards are in another view.
        self.assertEqual([u for u in asked if re.match("/api/(jobs|deploys|merged|main)", u)], [])
        self.assertLess(max(map(len, asked)), 7000)
        self.assertIn("/api/deploys/images", self.asked(standalone(), CHANGES))

    def test_only_the_repos_of_busy_runners_are_asked_for_jobs(self):
        asked = self.asked(with_ci(standalone()))
        self.assertEqual({u for u in asked if u.startswith("/api/jobs/")}, {"/api/jobs/homelab", "/api/jobs/homelab/7", "/api/jobs/wira360", "/api/jobs/wira360/8"})

    def test_an_expired_login_opens_the_page_again_once(self):
        expired = """<script>sessionStorage.loads = +(sessionStorage.loads || 0) + 1; document.documentElement.dataset.loads = sessionStorage.loads;
        window.fetch = async () => ({ok:false, status:0, type:"opaqueredirect"});</script></body>"""
        dom = run(standalone().replace("</body>", expired), budget=20000)
        self.assertIn('data-loads="2"', dom)
        self.assertIn('Your login has expired. <a href="">Log in again</a>', dom)   # it did not help, so now it waits

    def test_the_firewall_page_shows_the_last_speed_test(self):
        answer = """<script>{ const quiet = window.fetch;
        window.fetch = async url => url.endsWith("/api/speedtest") ? {ok:true, status:200, type:"basic", json:async () => ({data:
          {ping:5.394, download:98.9, upload:125.48, failed:false, server_name:"Test server", created_at:new Date().toISOString()}})} : quiet(url); }</script>"""
        dom = run(standalone().replace("</script>", "</script>" + answer, 1), page="/firewall")
        self.assertEqual(problems(dom), [])
        self.assertEqual(re.findall(r'<b class="">([^<]*)</b><span class="sub">(Download|Upload|Ping)<', dom),
                         [("99 Mbps", "Download"), ("125 Mbps", "Upload"), ("5 ms", "Ping")])

    def test_the_media_page_lists_every_download(self):
        slots = [{"nzo_id": f"q{i}", "filename": f"Queued.Show.S01E{i:02}.1080p", "status": "Queued", "percentage": "0", "timeleft": "0:00:00"} for i in range(1, 13)]
        done = [{"nzo_id": "both", "name": "Filed.Film.2020.1080p", "status": "Completed", "bytes": 1e9, "completed": 1},
                {"nzo_id": "bad", "name": "Broken.Film.2021.1080p", "status": "Failed", "bytes": 1e9, "completed": 2, "fail_message": "Unpacking failed"}]
        film = {"date": "2026-12-20T10:00:00Z", "downloadId": "both", "sourceTitle": "Filed.Film.2020.1080p", "data": {"size": "1000000000"},
                "movie": {"title": "Filed Film", "titleSlug": "1", "year": 2020}}
        pack = [{"date": "2026-12-21T10:00:00Z", "downloadId": "pack", "sourceTitle": "Packed.Show.S02.1080p", "data": {"size": "1000000000"},
                 "series": {"title": "Packed Show", "titleSlug": "packed-show"}, "episode": {"seasonNumber": 2, "episodeNumber": n}} for n in (1, 2, 3)]
        answers = {"/api/downloads": {"queue": {"status": "Paused", "kbpersec": "0", "noofslots": 12, "slots": slots}},
                   "/api/unpacking": {"history": {"slots": done}}, "/api/filed/films": {"records": [film]}, "/api/filed/shows": {"records": pack}}
        stub = f"""<script>{{ const quiet = window.fetch, answers = {json.dumps(answers)};
        window.fetch = async url => answers[url] ? {{ok:true, status:200, type:"basic", json:async () => answers[url]}} : quiet(url);
        setTimeout(() => [...document.querySelectorAll("#downloads button")].find(b => b.textContent.startsWith("Show all"))?.click(), 4000); }}</script>"""
        dom = run(standalone().replace("</script>", "</script>" + stub, 1), page="/media")
        self.assertEqual(problems(dom), [])
        dom = re.sub(r"<script>.*?</script>", "", dom, flags=re.S)
        card = dom[dom.index('id="downloads"'):]
        for i in range(1, 13):
            self.assertIn(f"Queued Show S01E{i:02}", card)
        self.assertEqual(card.count('title="Filed.Film.2020.1080p"'), 1)   # in both histories, listed once
        self.assertEqual(card.count("Packed Show S02, 3 episodes"), 1)
        self.assertLess(card.index("Broken Film 2021"), card.index("Packed Show S02"))
        self.assertLess(card.index("Packed Show S02"), card.index("Filed Film 2020"))

    def test_merged_pull_requests_are_counted_by_day_and_repo(self):
        # Yesterday has 101, one more than GitHub puts on a page.
        answer = """<script>{ const quiet = window.fetch, day = t => new Date(t + 3 * 36e5).toISOString().slice(0, 10);
        const pr = (repo, n) => Array(n).fill({repository_url:`https://api.github.com/repos/eduuh/${repo}`});
        const pages = {[`${day(Date.now())}/1`]:[3, [...pr("homelab", 2), ...pr("mt5", 1)]],
          [`${day(Date.now() - 864e5)}/1`]:[101, pr("homelab", 100)], [`${day(Date.now() - 864e5)}/2`]:[101, pr("byte_s", 1)]};
        window.fetch = async url => { const p = url.startsWith("/api/merged/") && pages[url.slice(12)];
          return p ? {ok:true, status:200, type:"basic", json:async () => ({total_count:p[0], items:p[1]})} : quiet(url); }; }</script>"""
        dom = run(standalone().replace("</script>", "</script>" + answer, 1), CHANGES)
        self.assertEqual(problems(dom), [])
        self.assertEqual(re.findall(r'<b class="">(\d+)</b><span class="sub">(Today|Yesterday)<', dom), [("3", "Today"), ("101", "Yesterday")])
        self.assertEqual(re.findall(r'<span class="n">([\w-]+)</span><span class="num ">(\d+) today · (\d+) yesterday<', dom),
                         [("homelab", "2", "100"), ("mt5", "1", "0"), ("byte_s", "0", "1")])

    def test_deploy_now_asks_first_then_sends_the_product_and_branch(self):
        page = """<script>{ const sent = [], quiet = window.fetch, $$ = s => document.querySelector(".ship " + s);
        window.fetch = async (url, o) => o?.method === "POST" ? (sent.push(url), {ok:true, status:204, type:"basic"}) : quiet(url);
        const steps = [
          () => { $$("select").value = "forge-web"; $$("select").dispatchEvent(new Event("change", {bubbles:true})); },
          // React only hears a value set the way typing sets it.
          () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call($$("input"), "feat/x"); $$("input").dispatchEvent(new Event("input", {bubbles:true})); },
          () => $$(".go").click(),
          () => { document.documentElement.dataset.asked = `${sent.length} ${$$(".say").textContent}`; $$(".go").click(); },
          () => { document.documentElement.dataset.sent = sent.join(" "); }];
        const next = () => { if ($$("form")) steps.shift()(); if (steps.length) setTimeout(next, 200); }; next(); }</script></body>"""
        dom = run(standalone().replace("</body>", page), CHANGES)
        self.assertEqual(problems(dom), [])
        self.assertIn('data-asked="0 Deploy Forge from feat/x to the homelab?"', dom)
        self.assertIn('data-sent="/api/deploy/app/forge-web?branch=feat/x"', dom)

    def test_production_asks_first_then_promotes_the_homelab_build(self):
        page = """<script>{ const sent = [], quiet = window.fetch, answer = o => ({ok:true, status:200, type:"basic", json:async () => o});
        const spec = image_spec => ({metric:{image_spec}, value:[0, "1"]});
        window.fetch = async (url, o) => o?.method === "POST" ? (sent.push(url), {ok:true, status:204, type:"basic"})
          : decodeURIComponent(url).includes("personal-web") ? answer({status:"success", data:{result:[spec("IMAGE@sha256:0")]}}) : quiet(url);
        const buttons = () => [...document.querySelectorAll(".live .btn")];
        const steps = [
          () => { buttons()[0].click(); },
          () => { document.documentElement.dataset.asked = `${sent.length} ${document.querySelector(".live .say").textContent}`; buttons()[0].click(); },
          () => { document.documentElement.dataset.sent = sent.join(" "); }];
        const next = () => { if (buttons().some(b => !b.disabled)) steps.shift()(); if (steps.length) setTimeout(next, 200); }; next(); }</script></body>"""
        by_hand, dom = (run(standalone().replace("</body>", page.replace("IMAGE", image)), CHANGES)
                        for image in ("registry.eduuh.com/personal-web:sha-1234567", "ghcr.io/eduuh/personal-web:sha-abcdef1"))
        self.assertIn("Deployed by hand: merge it first", by_hand)   # that build is not on main
        self.assertNotIn("data-sent", re.sub(r"<script>.*?</script>", "", by_hand, flags=re.S))
        self.assertEqual(problems(dom), [])
        self.assertIn('data-asked="0 Make sha-abcdef1 public at work.eduuh.com?"', dom)
        self.assertIn('data-sent="/api/deploy/live/personal-web/sha-abcdef1"', dom)

    def test_production_shows_the_blog_and_calls_the_newest_commit_main(self):
        page = """<script>{ const sent = [], quiet = window.fetch, answer = o => ({ok:true, status:200, type:"basic", json:async () => o});
        const spec = image_spec => ({metric:{image_spec}, value:[0, "1"]});
        const run = {id:1, event:"workflow_dispatch", status:"completed", conclusion:"CONCLUSION", display_title:"Deploy blog-web", head_sha:"abcdef1000", created_at:"2026-01-01T00:00:00Z", updated_at:"2026-01-01T00:05:00Z"};
        window.fetch = async (url, o) => o?.method === "POST" ? (sent.push(url), {ok:true, status:204, type:"basic"})
          : url === "/api/main" ? (MAIN ? answer({object:{sha:MAIN}}) : {ok:false, status:403, type:"basic"})
          : url === "/api/deploys/content" ? answer({workflow_runs:[run]})
          : decodeURIComponent(url).includes("blog-web") ? answer({status:"success", data:{result:[spec("ghcr.io/eduuh/blog-web:sha-abcdef1@sha256:0")]}}) : quiet(url);
        const row = () => [...document.querySelectorAll(".live")].find(r => r.textContent.includes("Blog")), button = () => row()?.querySelector(".btn");
        const steps = [
          () => { document.documentElement.dataset.builds = row().querySelector(".txt > .sub:last-child").textContent; button().click(); },
          () => { document.documentElement.dataset.asked = `${sent.length} ${row().querySelector(".say").textContent}`; button().click(); },
          () => { document.documentElement.dataset.sent = sent.join(" "); }];
        const next = () => { if (button() && !button().disabled) steps.shift()(); if (steps.length) setTimeout(next, 200); }; next(); }</script></body>"""
        cases = [('"abcdef1000"', "success", r"Homelab: Main · Production: Main, "),       # on main's newest commit
                 ('"1234567000"', "success", r"Homelab: sha-abcdef1 · Production: sha-abcdef1, "),   # main moved on
                 ("null", "success", r"Homelab: sha-abcdef1 · Production: sha-abcdef1, "),   # the token may not read main
                 ('"abcdef1000"', "failure", r"Homelab: Main · Production: unknown\"")]      # broke off before Cloudflare
        for main, conclusion, shown in cases:
            with self.subTest(main=main, conclusion=conclusion):
                dom = run(standalone().replace("</body>", page.replace("MAIN", main).replace("CONCLUSION", conclusion)), CHANGES)
                self.assertEqual(problems(dom), [])
                self.assertRegex(dom, r'data-builds="' + shown)
                self.assertIn('data-asked="0 Deploy the latest main to eduuh.com? The homelab\'s copy is updated too."', dom)
                self.assertIn('data-sent="/api/deploy/site/blog-web"', dom)


class Deploys(unittest.TestCase):
    def test_nginx_lets_through_what_the_page_offers(self):
        page, conf = (SRC / "deploy.tsx").read_text() + (SRC / "sources.ts").read_text(), (CLUSTER / "activity" / "default.conf.template").read_text()
        for name, path in ("APPS", "app"), ("SITES", "site"):
            offered = re.findall(r'"([a-z-]+)":"', re.search(rf"const {name}[^=]*= {{(.*?)}}", page)[1])
            allowed = re.search(rf"/api/deploy/{path}/\(\?<\w+>([^)]*)\)", conf)[1].split("|")
            self.assertEqual(sorted([*offered, "changed"]), sorted(allowed))
        promoted = re.findall(r'"([a-z-]+)":"', re.search(r"const PROMOTED[^=]*= {(.*?)}", page)[1])
        self.assertEqual(promoted, re.search(r"\(\?<live>([^)]*)\)", conf)[1].split("|"))
        released = re.findall(r'"([a-z-]+)":"', re.search(r"const RELEASED[^=]*= {(.*?)}", page)[1])
        self.assertLessEqual(set(released), set(re.search(r"\(\?<site>([^)]*)\)", conf)[1].split("|")))


class Runners(unittest.TestCase):
    def test_repos_match_the_runner_pods(self):
        page = re.search(r'CI_REPOS = "([^"]*)"', (SRC / "sources.ts").read_text())[1]
        pods = re.search(r"name: REPOS, value: ([^}]*?) }", (CLUSTER / "repo-runners.yaml").read_text())[1]
        self.assertEqual(page, pods)


if __name__ == "__main__":
    unittest.main()
