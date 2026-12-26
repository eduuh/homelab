#!/bin/bash
# repo.sh sets repo and index.
# shellcheck disable=SC2154
set -euo pipefail
. /scripts/repo.sh
export DEBIAN_FRONTEND=noninteractive
apt-get -qq update
# Chrome's libraries come last. bison to libncurses-dev build tmux.
apt-get -qq install -y --no-install-recommends \
  build-essential cmake docker-compose-v2 file fzf gh git jq libssl-dev openssh-client \
  pkg-config python3 rsync stow unzip xz-utils zip zsh \
  bison libevent-dev libncurses-dev \
  fonts-liberation libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcairo2 libcups2t64 \
  libdrm2 libgbm1 libnspr4 libnss3 libpango-1.0-0 libx11-xcb1 libxcomposite1 libxdamage1 \
  libxfixes3 libxkbcommon0 libxrandr2 >/dev/null

# GitHub's machines have it; Ubuntu's package of that name is another program.
curl -fsSLo /usr/local/bin/yq \
  "https://github.com/mikefarah/yq/releases/download/$YQ_VERSION/yq_linux_amd64"
echo "$YQ_SHA256  /usr/local/bin/yq" | sha256sum -c -
chmod 755 /usr/local/bin/yq

# Ubuntu's tmux is below workspan's floor.
tmux=/data/tmux-$TMUX_VERSION
if [ "$repo" = workspan ] && [ ! -x "$tmux/bin/tmux" ]; then
  curl -fsSLo /tmp/tmux.tar.gz \
    "https://github.com/tmux/tmux/releases/download/$TMUX_VERSION/tmux-$TMUX_VERSION.tar.gz"
  echo "$TMUX_SHA256  /tmp/tmux.tar.gz" | sha256sum -c -
  tar -xzf /tmp/tmux.tar.gz -C /tmp
  (cd "/tmp/tmux-$TMUX_VERSION" && ./configure --prefix="$tmux" && make -j4 install) >/dev/null
fi
[ ! -x "$tmux/bin/tmux" ] || ln -sfn "$tmux/bin/tmux" /usr/local/bin/tmux

# homelab opens its dashboard pages in it.
chrome=/data/chrome-$CHROME_VERSION
if [ "$repo" = homelab ] && [ ! -d "$chrome" ]; then
  curl -fsSLo /tmp/chrome.zip \
    "https://storage.googleapis.com/chrome-for-testing-public/$CHROME_VERSION/linux64/chrome-linux64.zip"
  echo "$CHROME_SHA256  /tmp/chrome.zip" | sha256sum -c -
  rm -rf "$chrome.tmp"
  unzip -q /tmp/chrome.zip -d "$chrome.tmp"
  rm /tmp/chrome.zip
  mv "$chrome.tmp" "$chrome"
fi
[ ! -d "$chrome" ] || ln -sfn "$chrome/chrome-linux64/chrome" /usr/local/bin/google-chrome

# Whatever group rootless Docker's socket ended up with.
groupadd -g "$(stat -c %g /docker/docker.sock)" docker-rootless
usermod -aG docker-rootless runner

if [ ! -d /data/runner ]; then
  rm -rf /data/runner.tmp
  cp -a /home/runner /data/runner.tmp
  mv /data/runner.tmp /data/runner
fi
chown runner:runner /data /data/runner

# Bash as PID 1 ignores SIGTERM otherwise, for the whole grace period.
trap 'exit 0' TERM
until [ -f /data/runner/.runner ]; do
  echo "Not registered to $repo yet: see the header of cluster/apps/repo-runners.yaml"
  sleep 10
done
cd /data/runner
exec setpriv --reuid=runner --regid=runner --init-groups ./run.sh
