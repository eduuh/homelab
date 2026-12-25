#!/usr/bin/env python3
"""Dry-run manifests against a throwaway Kubernetes API server.

Schemas (kubeconform) cover types and field names. Rules such as "hostnames are
lowercase" live only in the API server, and one object it rejects stops Flux from
applying anything. This starts etcd and kube-apiserver on localhost, with no nodes
and no link to the real cluster, and asks it the question Flux asks.

Usage: yq -o=json -I=0 all.yaml | check-api-server.py
KUBEBUILDER_ASSETS is the folder holding etcd, kube-apiserver and kubectl.

Not covered: what Helm charts render, and custom resources whose definitions a
chart installs. Those are listed as skipped.
"""
import collections
import json
import os
import pathlib
import secrets
import socket
import subprocess
import sys
import tempfile
import time

START_TIMEOUT = 60


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def group(obj):
    return obj["apiVersion"].rpartition("/")[0]


def as_list(objects):
    return json.dumps({"apiVersion": "v1", "kind": "List", "items": objects})


class ApiServer:
    def __init__(self, assets, tmp):
        self.assets, self.tmp, self.processes = assets, tmp, []

    def start(self, name, *args):
        log = open(self.tmp / f"{name}.log", "w")
        self.processes.append(
            (name, subprocess.Popen([self.assets / name, *args], stdout=log, stderr=log)))

    def __enter__(self):
        try:
            self._start_all()
        except BaseException:
            self.stop()
            raise
        return self

    def __exit__(self, *_):
        self.stop()

    def _start_all(self):
        etcd = f"http://127.0.0.1:{free_port()}"
        peer = f"http://127.0.0.1:{free_port()}"
        self.start("etcd", f"--data-dir={self.tmp / 'etcd'}", "--unsafe-no-fsync",
                   f"--listen-client-urls={etcd}", f"--advertise-client-urls={etcd}",
                   f"--listen-peer-urls={peer}", f"--initial-advertise-peer-urls={peer}",
                   f"--initial-cluster=default={peer}")

        key, tokens, port = self.tmp / "sa.key", self.tmp / "tokens.csv", free_port()
        subprocess.run(["openssl", "genrsa", "-out", key, "2048"], check=True, capture_output=True)
        token = secrets.token_hex(16)
        tokens.write_text(f"{token},check,check,system:masters\n")
        self.start("kube-apiserver", f"--etcd-servers={etcd}",
                   "--bind-address=127.0.0.1", "--advertise-address=127.0.0.1",
                   "--endpoint-reconciler-type=none",  # it refuses to publish a loopback address
                   f"--secure-port={port}", f"--cert-dir={self.tmp / 'certs'}",
                   f"--token-auth-file={tokens}", "--authorization-mode=RBAC",
                   "--service-cluster-ip-range=10.96.0.0/12",  # the cluster's own
                   "--allow-privileged=true",  # as Talos sets it
                   "--service-account-issuer=https://localhost",
                   f"--service-account-key-file={key}",
                   f"--service-account-signing-key-file={key}")

        self.kubeconfig = self.tmp / "kubeconfig"
        self.kubeconfig.write_text(json.dumps({
            "apiVersion": "v1", "kind": "Config", "current-context": "c",
            "clusters": [{"name": "c", "cluster": {
                "server": f"https://127.0.0.1:{port}", "insecure-skip-tls-verify": True}}],
            "users": [{"name": "c", "user": {"token": token}}],
            "contexts": [{"name": "c", "context": {"cluster": "c", "user": "c"}}],
        }))

        deadline = time.monotonic() + START_TIMEOUT
        while self.kubectl("get", "--raw", "/readyz").returncode:
            dead = [name for name, p in self.processes if p.poll() is not None]
            if dead or time.monotonic() > deadline:
                for name, _ in self.processes:
                    tail = (self.tmp / f"{name}.log").read_text().splitlines()[-15:]
                    print(f"--- {name}", *tail, sep="\n", file=sys.stderr)
                sys.exit(f"the test API server did not start ({', '.join(dead) or 'timed out'})")
            time.sleep(0.5)

    def stop(self):
        for _, process in reversed(self.processes):
            process.kill()
            process.wait()

    def kubectl(self, *args, stdin=None):
        return subprocess.run(
            [self.assets / "kubectl", f"--kubeconfig={self.kubeconfig}", *args],
            input=stdin, capture_output=True, text=True)

    def apply(self, objects, *args):
        return self.kubectl("apply", "--server-side", *args, "-f", "-", stdin=as_list(objects))


def read_objects(stream):
    decoder, text, position, objects = json.JSONDecoder(), stream.read(), 0, []
    while text[position:].strip():
        position += len(text[position:]) - len(text[position:].lstrip())
        obj, position = decoder.raw_decode(text, position)
        if obj:
            objects.append(obj)
    return objects


def check(server, objects):
    """Return the API server's complaints, or an empty string."""
    # These must really exist before anything that uses them can be checked. A
    # namespace may come from a Helm chart, so any that is used is created.
    crds = [o for o in objects if o["kind"] == "CustomResourceDefinition"]
    declared = {o["metadata"]["name"]: o for o in objects if o["kind"] == "Namespace"}
    used = {o["metadata"]["namespace"] for o in objects if o["metadata"].get("namespace")}
    namespaces = [declared.get(name) or
                  {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": name}}
                  for name in sorted(used | declared.keys())]
    setup = server.apply(namespaces + crds, "--force-conflicts")
    if setup.returncode:
        return setup.stderr
    if crds:
        ready = server.kubectl("wait", "--for=condition=Established", "--timeout=60s", "crd", "--all")
        if ready.returncode:
            return ready.stderr

    served = {g["name"] for g in json.loads(server.kubectl("get", "--raw", "/apis").stdout)["groups"]}
    # Built-in groups without a dot, such as apps, never come from a chart.
    skipped = [o for o in objects if "." in group(o) and group(o) not in served]
    done = {id(o) for o in crds + skipped + list(declared.values())}
    rest = [o for o in objects if id(o) not in done]

    result = server.apply(rest, "--dry-run=server", "--force-conflicts")
    accepted = result.stdout.count("(server dry run)")
    print(f"API server accepted {accepted} of {len(rest)} objects, "
          f"plus {len(crds)} CRDs and {len(declared)} namespaces")
    if skipped:
        kinds = collections.Counter(f"{o['kind']}.{group(o)}" for o in skipped)
        print("Skipped, defined by a Helm chart:",
              ", ".join(f"{kind} ({n})" for kind, n in sorted(kinds.items())))
    if result.returncode or accepted != len(rest):
        # Pod security only warns about workloads, and Flux applies them anyway.
        return "\n".join(line for line in result.stderr.splitlines()
                         if "would violate PodSecurity" not in line) or "some objects got no answer"
    return ""


def main():
    objects = read_objects(sys.stdin)
    if not objects:
        sys.exit("no manifests on stdin")
    assets = pathlib.Path(os.environ["KUBEBUILDER_ASSETS"]).resolve()
    with tempfile.TemporaryDirectory() as tmp, ApiServer(assets, pathlib.Path(tmp)) as server:
        problems = check(server, objects)
    if problems:
        print(problems, file=sys.stderr)
        sys.exit("Kubernetes rejects the objects above, so Flux would apply nothing.")


if __name__ == "__main__":
    main()
