#!/bin/bash
# repo.sh sets repo and index.
# shellcheck disable=SC2154
# Registration token on stdin, so it never shows in process arguments.
set -euo pipefail
. /scripts/repo.sh
IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN
export ACTIONS_RUNNER_INPUT_TOKEN
cd /data/runner
exec setpriv --reuid=runner --regid=runner --init-groups ./config.sh --unattended --replace \
  --url "https://github.com/eduuh/$repo" --name "cluster-$index" --labels cluster --work _work
