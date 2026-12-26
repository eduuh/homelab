"""The LAN image cache only helps for registries that both the nodes and zot know
about. Run from the repo root: python3 -m unittest discover -s network/tests"""

import http.client
import json
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "cluster/apps/image-cache"))
import prewarm  # noqa: E402

# intel-c-firewall is not part of the cluster.
NODES = ["amd-w-minipc", "intel-w-desktop", "intel-w-lenovothinkpad"]
MIRROR = re.compile(
    r"^kind: RegistryMirrorConfig\nname: (\S+)\nendpoints:\n  - url: (\S+)\n    overridePath: true$",
    re.M)


def mirrors(node):
    text = (REPO / f"provisioning/nodes/{node}.yaml").read_text(encoding="utf-8")
    return dict(MIRROR.findall(text))


def cache_registries():
    config = json.loads((REPO / "network/image-cache/config.json").read_text(encoding="utf-8"))
    return {r["content"][0]["destination"].strip("/") for r in config["extensions"]["sync"]["registries"]}


def repo_images():
    for directory in ("cluster", "provisioning"):
        for path in (REPO / directory).rglob("*.y*ml"):
            for image in re.findall(r"^\s*-?\s*image:\s*[\"']?([\w./:@-]+)",
                                    path.read_text(encoding="utf-8"), re.M):
                yield path.relative_to(REPO), image


class Mirrors(unittest.TestCase):
    def test_every_node_mirrors_what_the_cache_serves(self):
        want = {name: f"http://10.10.0.203:5000/v2/{name}" for name in cache_registries()}
        for node in NODES:
            with self.subTest(node):
                self.assertEqual(mirrors(node), want)

    def test_every_registry_in_use_is_cached(self):
        known = cache_registries()
        images = list(repo_images())
        self.assertGreater(len(images), 50)
        for path, image in images:
            with self.subTest(image, file=str(path)):
                self.assertIn(prewarm.parse(image)[0], known,
                              "add it to network/image-cache/config.json and every node patch")


class Prewarm(unittest.TestCase):
    def test_parse(self):
        for image, want in {
            "busybox": ("docker.io", "library/busybox", "latest"),
            "postgres:18-alpine": ("docker.io", "library/postgres", "18-alpine"),
            "valkey/valkey:9": ("docker.io", "valkey/valkey", "9"),
            "ghcr.io/eduuh/a:sha-1@sha256:ab": ("ghcr.io", "eduuh/a", "sha256:ab"),
            "excalidraw/excalidraw@sha256:cd": ("docker.io", "excalidraw/excalidraw", "sha256:cd"),
            "localhost:5000/x:1": ("localhost:5000", "x", "1"),
        }.items():
            with self.subTest(image):
                self.assertEqual(prewarm.parse(image), want)

    def test_cluster_images_include_rare_jobs_and_talos(self):
        pod = {"containers": [{"image": "a:1"}], "initContainers": [{"image": "b:1"}]}
        cron = {"containers": [{"image": "c:1"}]}
        node = {"metadata": {"name": "n", "annotations": {"extensions.talos.dev/schematic": "f00"}},
                "status": {"nodeInfo": {"kubeletVersion": "v1.37.4", "osImage": "Talos (v1.14.8)"}}}
        answers = {
            "/api/v1/pods": [{"spec": pod}],
            "/apis/batch/v1/cronjobs": [{"spec": {"jobTemplate": {"spec": {"template": {"spec": cron}}}}}],
            "/api/v1/nodes": [node],
        }
        self.assertEqual(prewarm.cluster_images(lambda path: {"items": answers.get(path, [])}), {
            "a:1", "b:1", "c:1", "ghcr.io/siderolabs/kubelet:v1.37.4",
            "factory.talos.dev/installer/f00:v1.14.8"})

    def test_retries_a_transfer_that_was_cut_off(self):
        cut = http.client.IncompleteRead(b"", 1)
        with mock.patch.object(prewarm, "warm", side_effect=[cut, 5]):
            self.assertEqual(prewarm.warm_with_retry("http://cache", "a:1", pause=0), 5)
        # An image that keeps failing is reported, and the rest still get cached.
        with mock.patch.object(prewarm, "warm_with_retry", side_effect=[cut, 5]) as warm, \
                mock.patch.object(sys, "argv", ["prewarm.py", "--cache", "http://cache", "a:1", "b:1"]):
            with self.assertRaisesRegex(SystemExit, "not cached: a:1$"):
                prewarm.main()
            self.assertEqual(warm.call_count, 2)

    def run_main(self, wanted, warm):
        """Runs main() on a fake clock that only sleep() moves. Returns the images tried."""
        clock = [0]
        with mock.patch.object(prewarm, "cluster_images", side_effect=wanted), \
                mock.patch.object(prewarm, "warm_with_retry", side_effect=warm) as tried, \
                mock.patch.object(prewarm.time, "monotonic", lambda: clock[0]), \
                mock.patch.object(prewarm.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s)), \
                mock.patch.dict(prewarm.os.environ, {"EXTRA_IMAGES": ""}), \
                mock.patch.object(sys, "argv", ["prewarm.py", "--cache", "http://c", "--retry-for", "300"]):
            try:
                prewarm.main()
            finally:
                self.tried = [call.args[1] for call in tried.call_args_list]

    def test_goes_back_to_an_image_the_cache_was_still_downloading(self):
        self.run_main([{"a:1", "b:1"}] * 2, [OSError("404"), 5, 5])
        self.assertEqual(self.tried, ["a:1", "b:1", "a:1"])

    def test_an_image_replaced_by_a_deploy_does_not_fail_the_run(self):
        self.run_main([{"a:1", "b:1"}, {"a:2", "b:1"}], [OSError("404"), 5, 5])
        self.assertEqual(self.tried, ["a:1", "b:1", "a:2"])

    def test_gives_up_when_the_retry_time_is_over(self):
        # The API failing in between does not end the run or lose the list.
        with self.assertRaisesRegex(SystemExit, "not cached: a:1$"):
            self.run_main([{"a:1"}, OSError("api"), {"a:1"}, {"a:1"}], OSError("404"))
        self.assertEqual(self.tried, ["a:1"] * 4)


if __name__ == "__main__":
    unittest.main()
