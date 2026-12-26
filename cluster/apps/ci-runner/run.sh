#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get -qq update
apt-get -qq install -y --no-install-recommends \
  build-essential gh git jq libicu-dev libkrb5-3 openssh-client python3 rsync unzip xz-utils zip \
  fonts-liberation libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcairo2 libcups2t64 \
  libdrm2 libgbm1 libnspr4 libnss3 libpango-1.0-0 libx11-xcb1 libxcomposite1 libxdamage1 \
  libxfixes3 libxkbcommon0 libxrandr2 >/dev/null

dotnet=/data/dotnet-$DOTNET_VERSION
if [ ! -d "$dotnet" ]; then
  curl -fsSLo /tmp/dotnet.tar.gz \
    "https://builds.dotnet.microsoft.com/dotnet/Sdk/$DOTNET_VERSION/dotnet-sdk-$DOTNET_VERSION-linux-x64.tar.gz"
  echo "$DOTNET_SHA512  /tmp/dotnet.tar.gz" | sha512sum -c -
  rm -rf "$dotnet.tmp"
  mkdir "$dotnet.tmp"
  tar -xzf /tmp/dotnet.tar.gz -C "$dotnet.tmp"
  rm /tmp/dotnet.tar.gz
  mv "$dotnet.tmp" "$dotnet"
fi
ln -sfn "$dotnet/dotnet" /usr/local/bin/dotnet

# Some jobs use node without actions/setup-node.
node=/data/node-$NODE_VERSION
if [ ! -d "$node" ]; then
  curl -fsSLo /tmp/node.tar.xz \
    "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz"
  echo "$NODE_SHA256  /tmp/node.tar.xz" | sha256sum -c -
  rm -rf "$node.tmp"
  mkdir "$node.tmp"
  tar -xJf /tmp/node.tar.xz --strip-components=1 -C "$node.tmp"
  rm /tmp/node.tar.xz
  mv "$node.tmp" "$node"
fi
ln -sfn "$node"/bin/{node,npm,npx} /usr/local/bin/

# Whatever group rootless Docker's socket ended up with.
groupadd -g "$(stat -c %g /docker/docker.sock)" docker-rootless
usermod -aG docker-rootless runner

mkdir -p /data/home
[ -d /data/runner ] || cp -a /home/runner /data/runner
chown runner:runner /data/home /data/runner

# Bash as PID 1 ignores SIGTERM otherwise, for the whole grace period.
trap 'exit 0' TERM
until [ -f /data/runner/.runner ]; do
  echo "Not registered yet: see the header of cluster/apps/ci-runner.yaml"
  sleep 10
done
cd /data/runner
exec setpriv --reuid=runner --regid=runner --init-groups ./run.sh
