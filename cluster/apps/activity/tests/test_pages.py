"""Open each activity page in headless Chrome with canned answers and fail on a script error.

The pages are single inline scripts with no build step, so a typo or a name left
behind by a refactor only shows when a browser runs them.
"""
import json
import pathlib
import re
import shutil
import subprocess
import tempfile
import unittest

SITE = pathlib.Path(__file__).resolve().parent.parent
PAGES = ["index.html", "apps.html", "media.html", "firewall.html", "health.html"]
CHROME = next((p for p in map(shutil.which, ["google-chrome", "chromium", "chromium-browser"]) if p), None)

# Runs before the page's own scripts. Every request gets an empty answer of the right
# kind, so loaders run to the end or fail the way they do when a source is down.
STUB = r"""<script>
const fail = m => { document.documentElement.dataset.jserr = (document.documentElement.dataset.jserr || "") + m + " | "; };
addEventListener("error", e => fail(`${e.message} (line ${e.lineno})`));
addEventListener("unhandledrejection", e => fail(String(e.reason)));
window.fetch = async url => {
  const body = url.includes("/api/prom/") ? {status:"success", data:{result:[]}} : url.endsWith("/apps.json") ? APPS
    : /\/api\/(alerts|commits|watching|upcoming)/.test(url) ? [] : {};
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


def standalone(page):
    """The page with its stylesheet and scripts inlined and the stub in front."""
    html = (SITE / page).read_text()
    stub = STUB % (SITE / "apps.json").read_text()
    html = re.sub(r'<script src="/([\w.]+)"></script>', lambda m: f"<script>{(SITE / m[1]).read_text()}</script>", html)
    return html.replace("<script>", stub + "<script>", 1)


def run(html):
    """Chrome's view of the page after eight seconds of its own clock."""
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp, "page.html")
        path.write_text(html)
        return subprocess.run(
            [CHROME, "--headless", "--no-sandbox", "--disable-gpu", f"--user-data-dir={tmp}/profile",
             "--virtual-time-budget=8000", "--dump-dom", path.as_uri()],
            capture_output=True, text=True, timeout=120, check=True).stdout


def problems(dom):
    """Script errors: uncaught ones, and names that do not exist caught by a page's own retry."""
    found = re.findall(r'data-jserr="([^"]*)"', dom)
    banner = re.search(r'<div id="err".*?</div>\s*<', dom, re.S)
    # Only missing names: an empty answer makes ".filter is not a function" an honest failure.
    if banner and "is not defined" in banner[0]:
        found.append(re.sub(r"<[^>]+>", " ", banner[0]).strip())
    return found


@unittest.skipUnless(CHROME, "needs Chrome or Chromium")
class Pages(unittest.TestCase):
    def test_pages_run_without_script_errors(self):
        for page in PAGES:
            with self.subTest(page=page):
                self.assertEqual(problems(run(standalone(page))), [])

    def test_deploys_by_hand_are_marked(self):
        dom = run(with_commits(standalone("index.html")))
        self.assertEqual(problems(dom), [])
        dom = re.sub(r"<script>.*?</script>", "", dom, flags=re.S)   # the script holds the row's template
        rows = re.findall(r'<div class="dep">.*?</div>', dom)
        self.assertEqual(["Deployed by hand" in r for r in rows], [True, True, False, False])
        self.assertEqual(len(re.findall(r'<a class="dot [^"]*\blocal\b', dom)), 2)

    def test_a_broken_page_is_caught(self):
        broken = standalone("media.html").replace("renderWatching);", "renderWatchingTypo);", 1)
        self.assertTrue(problems(run(broken)))


if __name__ == "__main__":
    unittest.main()
