# The coding laptop's image: code-server plus the packages it used to install at
# every start. T3 Code and Claude Code are not here: they update themselves, so
# they live on the home volume (start.sh in cluster/apps/laptop.yaml).
FROM codercom/code-server:4.151.0-noble@sha256:506d084fb5cc177a0908280308272b0fe504e62194492c2e55a4afc34fccf235

# Ties the GHCR package to this repo, whose workflow pushes it.
LABEL org.opencontainers.image.source=https://github.com/eduuh/homelab

ARG NODE_VERSION=26.15.1
ARG NODE_SHA256=382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae

USER root
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    build-essential fzf gh jq less python3 python3-venv ripgrep tmux unzip xz-utils zip \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSLo /tmp/node.tar.xz \
    "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" \
  && echo "$NODE_SHA256  /tmp/node.tar.xz" | sha256sum -c - \
  && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
    --exclude='*.md' --exclude=LICENSE \
  && rm /tmp/node.tar.xz

# `npm install -g` goes on the home volume, so it needs no sudo and survives a restart.
ENV PATH=/home/coder/.local/bin:$PATH NPM_CONFIG_PREFIX=/home/coder/.local
USER 1000
