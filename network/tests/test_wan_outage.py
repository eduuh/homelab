"""Settings that keep the cluster working with the internet down.

They are easy to forget and nothing shows they are missing until an outage.
See docs/reboot-resilience.md.
"""

import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

# Not in the cluster; its patch is only a hostname.
ABSENT_NODES = {"intel-c-firewall.yaml"}

# An explicit Always, or a :latest tag, which defaults to Always.
NEEDS_REGISTRY = re.compile(
    r"^\s*(?:-\s+)?(?:imagePullPolicy:\s*[\"']?Always\b|image:\s*[\"']?[^\s\"'#]+:latest\b)"
)
BOOT_TIMEOUT = re.compile(r"^    bootTimeout:\s*[1-9]", re.MULTILINE)


class WanOutage(unittest.TestCase):
    def test_pods_restart_from_the_node_image_cache(self):
        files = sorted((REPO / "cluster").rglob("*.yaml"))
        self.assertTrue(files)
        bad = [
            f"{path.relative_to(REPO)}:{number}"
            for path in files
            for number, line in enumerate(
                path.read_text(encoding="utf-8").splitlines(), 1
            )
            if NEEDS_REGISTRY.match(line)
        ]
        self.assertEqual(bad, [], "pin the tag and use imagePullPolicy: IfNotPresent")

    def test_nodes_boot_without_ntp(self):
        patches = [
            path
            for path in sorted((REPO / "provisioning" / "nodes").glob("*.yaml"))
            if path.name not in ABSENT_NODES
        ]
        self.assertTrue(patches)
        bad = [
            path.name
            for path in patches
            if not BOOT_TIMEOUT.search(path.read_text(encoding="utf-8"))
        ]
        self.assertEqual(bad, [], "set machine.time.bootTimeout; unset waits forever")


if __name__ == "__main__":
    unittest.main()
