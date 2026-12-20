# devbox

A personal Ubuntu 24.04 dev machine that runs as a pod on `amd-w-minipc`, for
C++/DSA work in [`eduuh/byte_s`](https://github.com/eduuh/byte_s) with nvim and
tmux. You reach it from anywhere over Tailscale.

| How | Command / URL |
|-----|---------------|
| ssh (daily driver) | `ssh eduuh@devbox` |
| Browser terminal | `https://devbox.pig-logarithm.ts.net` |
| Fallback | `kubectl exec -it -n devbox deploy/devbox -c devbox -- runuser -l eduuh` |

ssh and the browser both attach to the same tmux session, `main`. You can start
something on the laptop and pick it up in a browser.

- **Image:** this folder. `.github/workflows/devbox-image.yml` builds it to
  `ghcr.io/eduuh/devbox` on every merge to `main`, plus weekly for Ubuntu
  updates.
- **Manifests:** `cluster/apps/devbox.yaml`.

## What persists

`/home` is a 50Gi Longhorn PVC (`devbox-home`, 2 replicas, backed up daily),
so these survive pod restarts and image rebuilds:

- Your home folder: repos, dotfiles, nvim plugins and Mason LSPs, shell history.
- Everything the dotfiles installer puts under `$HOME`: nvim, nvm/node, pnpm,
  rustup, fzf.
- The ssh host key, in `/home/.devbox`, so `ssh devbox` never warns about a
  changed key.

**Not persistent:** anything installed with `sudo apt install`. It is gone after
a restart. Add the package to the `Dockerfile` instead.

The image already has the C++ toolchain: clang/clangd/lldb 18, g++/gdb,
cmake, ninja, valgrind and ccache. It also has everything in the dotfiles'
Ubuntu package lists.

## One-time setup

1. **Tailscale auth key.** In the admin console (Settings > Keys), generate an
   auth key with tag `tag:devbox`. That tag exists once
   `tailscale/policy.hujson` is merged. The key can be non-reusable and
   non-ephemeral. Store it in 1Password vault `homelab`, item
   `devbox.tailscale-authkey`, field `TS_AUTHKEY`.
2. **ssh keys.** The box trusts the public keys on your GitHub account
   (`github.com/eduuh.keys`). It fetches them at every start and caches them on
   the PVC. To add a device, add its key on GitHub, then run
   `kubectl -n devbox rollout restart deploy/devbox`.
3. **Dotfiles**, once, inside the box (over ssh or the browser terminal):

   ```bash
   curl -fsSL https://raw.githubusercontent.com/eduuh/dotfiles/main/bootstrap.sh | bash -s -- --profile dev
   ```

   Prep asks you to sign in to GitHub. Then setup installs nvim, your nvim
   config, node, rust and the rest into `$HOME`. It skips its systemd-only
   steps automatically.
4. **The repo:**

   ```bash
   git clone git@github.com:eduuh/byte_s ~/projects/byte_s
   ```

## Tips

- **Clipboard:** nvim `vim.g.clipboard = 'osc52'` and tmux
  `set -g set-clipboard on` copy straight to the laptop or browser clipboard.
- **Browser keys:** the browser keeps `Ctrl-W`, `Ctrl-T` and `Ctrl-N` for
  itself. Installing the page as an app (Chrome: Install app) hands most of
  them to nvim.
- **git push without a key in the pod:** use `ssh -A eduuh@devbox` to forward
  your laptop's agent, or sign in with `gh auth login` inside the box.
- **Not available:** Docker/podman. The pod is unprivileged, so it cannot build
  container images.
