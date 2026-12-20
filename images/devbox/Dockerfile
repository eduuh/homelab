# Personal dev box: a long-lived pod on amd-w-minipc reached over Tailscale
# (ssh and a ttyd browser terminal). Manifests: cluster/apps/devbox.yaml.
#
# Only the system layer lives here. /home is a Longhorn PVC, so everything the
# dotfiles installer puts under $HOME (nvim, nvm/node, pnpm, rustup, fzf, nvim
# plugins, repos) survives restarts and image rebuilds. Anything installed with
# apt at runtime does NOT: add it below instead.
#
# The apt lists mirror dotfiles' .bin/setup/ubuntu.sh (common + ubuntu-specific,
# minus the GUI ones), so its dpkg checks pass and setup.sh installs nothing
# that a restart would lose.
FROM ubuntu:24.04

ARG USERNAME=eduuh
ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=Africa/Nairobi

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      # base system
      ca-certificates curl wget gnupg sudo locales tzdata tini less file \
      openssh-server openssh-client procps psmisc iproute2 iputils-ping dnsutils \
      software-properties-common \
      # shell + editor tooling (dotfiles: common_software)
      zsh tmux git git-lfs stow make cmake ninja-build ripgrep fd-find unzip zip \
      tree jq xz-utils \
      # C/C++: byte_s builds with clang++ -std=c++20 and debugs with lldb/gdb
      build-essential gdb valgrind clang clangd clang-format clang-tidy lldb lld \
      libc++-dev libc++abi-dev ccache bear pkg-config \
      # dotfiles: install_common_packages / install_ubuntu_specific_packages
      python3 python3-venv python3-pip bubblewrap socat strace shfmt \
      libicu-dev libkrb5-3 libssl-dev zlib1g manpages-dev manpages-posix-dev \
 && sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen \
 # ssh and runuser logins read these, not the container's ENV.
 && echo 'LANG=en_US.UTF-8' > /etc/default/locale \
 && ln -sf "/usr/share/zoneinfo/${TZ}" /etc/localtime && echo "${TZ}" > /etc/timezone \
 && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*

# Set only once locale-gen has run, or every apt step warns about it.
ENV LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8

# Browser terminal. Static binary, pinned by checksum.
RUN curl -fsSL -o /usr/local/bin/ttyd \
      "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && echo "${TTYD_SHA256}  /usr/local/bin/ttyd" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/ttyd

# The one login user, uid 1000. Its home is created on the PVC by the
# entrypoint, not here (the mount would hide it). '*' = no password, but not
# locked, so key-based ssh still works. Passwordless sudo for apt and friends.
RUN userdel -r ubuntu 2>/dev/null || true \
 && useradd --uid 1000 --user-group --no-create-home --home-dir "/home/${USERNAME}" \
      --shell /usr/bin/zsh "${USERNAME}" \
 && usermod -p '*' "${USERNAME}" \
 && echo "${USERNAME} ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/${USERNAME}" \
 && chmod 0440 "/etc/sudoers.d/${USERNAME}" \
 # Containers lack CAP_AUDIT_CONTROL; a required pam_loginuid fails every login.
 && sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' \
      /etc/pam.d/sshd /etc/pam.d/login \
 && rm -f /etc/ssh/ssh_host_* \
 # A fresh home has no .zshrc, so zsh would open its new-user wizard in every
 # shell until the dotfiles are installed. Their stow step backs this file up.
 && printf '%s\n' '# Placeholder: install the dotfiles (images/devbox/README.md).' \
      'PROMPT="%n@devbox %~ %# "' > /etc/skel/.zshrc

COPY sshd_config /etc/ssh/sshd_config
COPY entrypoint.sh /usr/local/bin/devbox-entrypoint

# No WORKDIR under /home: the runtime would create it root-owned on the PVC.
ENV DEVBOX_USER=${USERNAME}
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/devbox-entrypoint"]
