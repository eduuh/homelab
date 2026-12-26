"""Fill the LAN image cache (network/image-cache/) with every image in use.

    prewarm.py --cache http://10.10.0.203:5000            # images from the Kubernetes API
    prewarm.py --cache http://10.10.0.203:5000 IMAGE...   # just these

Nodes only pull an image they do not have, so without this the cache would miss
everything that was already on a node when the mirror was set up. The daily run
also renews "last pulled", which the cache's retention goes by.

One image at a time: the cache has 512 MB of RAM and shares the house's uplink.
Exits 1 if any image could not be cached. Standard library only.
"""

import argparse
import http.client
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.request

ACCEPT = ", ".join([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.docker.distribution.manifest.v2+json",
])
# The cache answers a blob request only once the blob has arrived from upstream,
# and its own writeTimeout is 30m.
TIMEOUT = 1800
# Between rounds of --retry-for.
RETRY_PAUSE = 120
# URLError is an OSError. A transfer cut off halfway is an HTTPException, which is not.
FAILURES = (OSError, http.client.HTTPException, ValueError, KeyError)
SERVICE_ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount"
WORKLOADS = {
    "/api/v1/pods": ("spec",),
    "/apis/apps/v1/deployments": ("spec", "template", "spec"),
    "/apis/apps/v1/statefulsets": ("spec", "template", "spec"),
    "/apis/apps/v1/daemonsets": ("spec", "template", "spec"),
    # Jobs that run rarely have no pod to list most of the time.
    "/apis/batch/v1/cronjobs": ("spec", "jobTemplate", "spec", "template", "spec"),
}


def parse(image):
    """Split an image reference the way containerd does: (registry, path, tag or digest)."""
    first, _, rest = image.partition("/")
    if rest and ("." in first or ":" in first or first == "localhost"):
        registry, path = first, rest
    else:
        registry, path = "docker.io", image
    path, _, digest = path.partition("@")
    tag = ""
    if ":" in path:
        path, tag = path.rsplit(":", 1)
    if registry == "docker.io" and "/" not in path:
        path = "library/" + path
    # With both, containerd pulls the digest and never looks at the tag.
    return registry, path, digest or tag or "latest"


def pod_images(spec):
    return {c["image"] for kind in ("containers", "initContainers", "ephemeralContainers")
            for c in spec.get(kind) or [] if c.get("image")}


def node_images(node):
    """What Talos itself pulls for a node; none of it shows up as a pod."""
    info = node["status"]["nodeInfo"]
    images = {"ghcr.io/siderolabs/kubelet:" + info["kubeletVersion"]}
    schematic = (node["metadata"].get("annotations") or {}).get("extensions.talos.dev/schematic")
    version = re.search(r"\((v[\d.]+)\)", info.get("osImage", ""))
    if schematic and version:
        images.add(f"factory.talos.dev/installer/{schematic}:{version.group(1)}")
    else:
        print(f"note: no schematic annotation on {node['metadata']['name']}, "
              "so its Talos installer is not cached", file=sys.stderr)
    return images


def cluster_images(get):
    images = set()
    for path, keys in WORKLOADS.items():
        for item in get(path)["items"]:
            for key in keys:
                item = item[key]
            images |= pod_images(item)
    for node in get("/api/v1/nodes")["items"]:
        images |= node_images(node)
    return images


def kubernetes_get(path):
    with open(f"{SERVICE_ACCOUNT}/token", encoding="utf-8") as f:
        token = f.read()
    host, port = os.environ["KUBERNETES_SERVICE_HOST"], os.environ["KUBERNETES_SERVICE_PORT"]
    request = urllib.request.Request(f"https://{host}:{port}{path}",
                                     headers={"Authorization": "Bearer " + token})
    context = ssl.create_default_context(cafile=f"{SERVICE_ACCOUNT}/ca.crt")
    with urllib.request.urlopen(request, timeout=60, context=context) as response:
        return json.load(response)


def fetch(url, headers):
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers),
                                timeout=TIMEOUT) as response:
        return response.read()


def warm(cache, image):
    """Make the cache hold image for linux/amd64. Returns its compressed size."""
    registry, path, reference = parse(image)
    base = f"{cache}/v2/{registry}/{path}"

    def manifest(ref):
        return json.loads(fetch(f"{base}/manifests/{ref}", {"Accept": ACCEPT}))

    document = manifest(reference)
    if "manifests" in document:
        children = [m["digest"] for m in document["manifests"]
                    if (m.get("platform") or {}).get("os") == "linux"
                    and m["platform"].get("architecture") == "amd64"]
        if not children:
            raise ValueError("no linux/amd64 build")
        document = manifest(children[0])
    # The last byte of a blob only arrives when the rest of it has.
    blobs = [document["config"], *document["layers"]]
    for blob in blobs:
        last = blob["size"] - 1
        if last >= 0:
            fetch(f"{base}/blobs/{blob['digest']}", {"Range": f"bytes={last}-{last}"})
    return sum(blob["size"] for blob in blobs)


def warm_with_retry(cache, image, attempts=3, pause=10):
    for attempt in range(1, attempts + 1):
        try:
            return warm(cache, image)
        except FAILURES as error:
            if attempt == attempts:
                raise
            print(f"retry {image}: {error}", flush=True)
            time.sleep(pause)


def warm_each(cache, images):
    """Returns the images that are now cached."""
    cached = set()
    for image in sorted(images):
        started = time.monotonic()
        try:
            size = warm_with_retry(cache, image)
        except FAILURES as error:
            print(f"FAILED {image}: {error}", flush=True)
        else:
            cached.add(image)
            print(f"ok {image} ({size / 1e6:.0f} MB, {time.monotonic() - started:.0f}s)", flush=True)
    return cached


def main():
    parser = argparse.ArgumentParser(description=__doc__.partition("\n")[0])
    parser.add_argument("--cache", required=True, help="base URL of the cache")
    parser.add_argument("--retry-for", type=int, default=0, metavar="SECONDS",
                        help="go back to failed images for this long after the first pass")
    parser.add_argument("images", nargs="*", help="default: every image the cluster uses")
    args = parser.parse_args()
    cache = args.cache.rstrip("/")

    def wanted():
        return set(args.images) or (
            cluster_images(kubernetes_get) | set(os.environ.get("EXTRA_IMAGES", "").split()))

    images = wanted()
    cached = warm_each(cache, images)
    # When upstream cuts a layer off, the cache downloads it again by itself, and
    # until that is done it answers 404 at once. That can take many minutes.
    deadline = time.monotonic() + args.retry_for
    while images - cached and time.monotonic() < deadline:
        print(f"{len(images - cached)} not cached, trying again in {RETRY_PAUSE}s", flush=True)
        time.sleep(RETRY_PAUSE)
        try:
            # A deploy may have replaced the image that failed.
            images = wanted()
        except FAILURES as error:
            print(f"keeping the old image list: {error}", flush=True)
        cached |= warm_each(cache, images - cached)
    failed = sorted(images - cached)
    print(f"{len(images) - len(failed)} of {len(images)} images cached")
    if failed:
        sys.exit("not cached: " + ", ".join(failed))


if __name__ == "__main__":
    main()
