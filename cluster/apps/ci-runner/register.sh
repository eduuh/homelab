#!/bin/bash
# Registration token on stdin, so it never shows in process arguments.
set -euo pipefail
IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN
export ACTIONS_RUNNER_INPUT_TOKEN
cd /data/runner
exec setpriv --reuid=runner --regid=runner --init-groups ./config.sh --unattended --replace \
  --url https://github.com/eduuh/wira360 --name "$RUNNER_NAME" --labels "$RUNNER_LABELS" --work _work
