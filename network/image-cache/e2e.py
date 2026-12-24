"""Prove the image cache works with the internet gone. Run by CI, as root, on a
throwaway Linux machine with containerd: it installs into /etc/zot and
/var/lib/zot and adds firewall rules.

    sudo python3 network/image-cache/e2e.py <zot binary>

It runs the real config.json, pulls with containerd through the same mirror
settings Talos writes, then drops every packet zot sends and pulls again.
"""

import json
import os
import pwd
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PREWARM = REPO / "cluster/apps/image-cache/prewarm.py"
sys.path.insert(0, str(PREWARM.parent))
import prewarm  # noqa: E402

CACHE = "http://127.0.0.1:5000"
USER = "zot"
PINNED = ("docker.io/library/nginx@sha256:"
          "caf4e1e032a20f9c3c5e28fc7f25ffd768ad8677b4975c54193075997b3a97e3")
# One per upstream that CI can reach; registry.eduuh.com is LAN only.
WARMED = [
    PINNED,
    "docker.io/library/busybox:1.37",
    "docker.io/mikefarah/yq:4.55.1",
    "ghcr.io/fluxcd/notification-controller:v1.9.3",
    "registry.k8s.io/pause:3.10.2",
    "quay.io/prometheus/busybox:latest",
    "lscr.io/linuxserver/prowlarr:3.1.0.5799-ls170",
    "factory.talos.dev/installer/"
    "65cf8364cd0de4cf7b851dc7067a2db83d0ba04f11d8635c6cd3334be6ffb825:v1.14.8",
]
# Pulled by containerd first, so it goes through zot's streaming path.
STREAMED = "docker.io/curlimages/curl:8.12.0"
NEVER_CACHED = "docker.io/library/alpine:3.20"

zot_process = None


def run(*cmd, check=True, **kwargs):
    return subprocess.run(cmd, check=check, text=True, capture_output=True, **kwargs)


def step(text):
    print(f"\n== {text}", flush=True)


def start_zot(binary, config="/etc/zot/config.json"):
    global zot_process
    stop_zot()
    log = open("/tmp/zot.log", "a", encoding="utf-8")
    zot_process = subprocess.Popen([binary, "serve", config], stdout=log, stderr=log, user=USER)
    for _ in range(60):
        try:
            urllib.request.urlopen(CACHE + "/readyz", timeout=2).close()
            return
        except OSError:
            time.sleep(0.5)
    sys.exit("zot did not become ready")


def stop_zot():
    if zot_process:
        zot_process.terminate()
        zot_process.wait(30)


def write_hosts(directory, fallback):
    """What Talos generates from a RegistryMirrorConfig. Without fallback the
    real registry is replaced by a closed port, so only the mirror can serve."""
    for entry in json.loads((HERE / "config.json").read_text())["extensions"]["sync"]["registries"]:
        name = entry["content"][0]["destination"].strip("/")
        server = entry["urls"][0] if fallback else "http://127.0.0.1:1"
        (directory / name).mkdir(exist_ok=True)
        (directory / name / "hosts.toml").write_text(
            f'server = "{server}"\n[host."{CACHE}/v2/{name}"]\n'
            '  capabilities = ["pull", "resolve"]\n  override_path = true\n')


def pull(image, hosts, check=True):
    # A fresh containerd namespace is a node that has never run the image.
    # `images rm --sync` drops the content too, so nothing is reused.
    # --skip-metadata: ctr otherwise also fetches the manifests of every other
    # platform. The nodes do not (Talos sets use_local_image_pull), and the
    # cache only holds linux/amd64.
    started = time.monotonic()
    result = run("ctr", "-n", "e2e", "images", "pull", "--platform", "linux/amd64",
                 "--skip-metadata", "--hosts-dir", str(hosts), image, check=False)
    seconds = time.monotonic() - started
    run("ctr", "-n", "e2e", "images", "rm", "--sync", image, check=False)
    if check and result.returncode:
        sys.exit(f"pull of {image} failed after {seconds:.0f}s:\n{result.stdout}{result.stderr}")
    print(f"{'pulled' if not result.returncode else 'refused'} {image} in {seconds:.1f}s", flush=True)
    return result.returncode == 0


def cached(image):
    """Whether the manifest is in storage. Only meaningful with the upstream blocked."""
    registry, path, reference = prewarm.parse(image)
    try:
        prewarm.fetch(f"{CACHE}/v2/{registry}/{path}/manifests/{reference}", {"Accept": prewarm.ACCEPT})
        return True
    except urllib.error.HTTPError:
        return False


def retention_config(keep_untagged):
    """config.json with every retention age cut to seconds."""
    config = json.loads((HERE / "config.json").read_text())
    config["storage"].update(gcDelay="1s", gcInterval="5s")
    config["storage"]["retention"]["delay"] = "1s"
    policy = config["storage"]["retention"]["policies"][0]
    if not keep_untagged:
        del policy["keepUntagged"]
    path = f"/etc/zot/retention-{keep_untagged}.json"
    Path(path).write_text(json.dumps(config))
    return path


def main():
    binary = os.path.abspath(sys.argv[1])
    try:
        pwd.getpwnam(USER)
    except KeyError:
        run("useradd", "--system", USER)
    os.makedirs("/etc/zot", exist_ok=True)
    os.makedirs("/var/lib/zot", exist_ok=True)
    run("chown", f"{USER}:", "/var/lib/zot")
    Path("/etc/zot/config.json").write_text((HERE / "config.json").read_text())
    Path("/etc/zot/credentials.json").write_text("{}")
    run(binary, "verify", "/etc/zot/config.json")

    with tempfile.TemporaryDirectory() as tmp:
        only_mirror, with_fallback = Path(tmp, "mirror"), Path(tmp, "fallback")
        for directory, fallback in ((only_mirror, False), (with_fallback, True)):
            directory.mkdir()
            write_hosts(directory, fallback)

        step("online: pre-warm one image per registry")
        start_zot(binary)
        print(run(sys.executable, str(PREWARM), "--cache", CACHE, *WARMED).stdout)

        step("online: containerd pulls an image the cache does not have yet")
        pull(STREAMED, only_mirror)

        step("nobody can push")
        request = urllib.request.Request(f"{CACHE}/v2/docker.io/library/evil/blobs/uploads/",
                                         method="POST")
        try:
            urllib.request.urlopen(request, timeout=10).close()
            sys.exit("an anonymous push was accepted")
        except urllib.error.HTTPError as error:
            if error.code not in (401, 403):
                raise
            print("refused with", error.code)

        step("metrics")
        metrics = prewarm.fetch(CACHE + "/metrics", {}).decode()
        if "zot_repo_storage_bytes" not in metrics:
            sys.exit("no zot_repo_storage_bytes in /metrics")
        print("ok")

        step("upstream blocked, zot restarted: everything cached still pulls")
        time.sleep(5)  # let the streamed image commit
        for tool in ("iptables", "ip6tables"):
            run(tool, "-I", "OUTPUT", "-m", "owner", "--uid-owner", USER, "!", "-o", "lo", "-j", "DROP")
        start_zot(binary)
        for image in [*WARMED, STREAMED]:
            pull(image, only_mirror)

        step("control: an image that was never cached does not")
        if pull(NEVER_CACHED, only_mirror, check=False):
            sys.exit("the upstream is not really blocked, so this test proves nothing")

        step("retention keeps a digest-pinned image in use")
        start_zot(binary, retention_config(keep_untagged=True))
        time.sleep(45)
        if not cached(PINNED):
            sys.exit("garbage collection deleted a digest-pinned image")
        print("kept")
        step("control: without keepUntagged it would be deleted")
        start_zot(binary, retention_config(keep_untagged=False))
        time.sleep(45)
        print("deleted, as expected" if not cached(PINNED) else
              "WARNING: still there, so the check above proves nothing")

        step("cache down: containerd falls back to the real registry")
        stop_zot()
        pull(NEVER_CACHED, with_fallback)
    print("\nall checks passed")


if __name__ == "__main__":
    try:
        main()
    finally:
        stop_zot()
