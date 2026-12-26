# shellcheck shell=bash disable=SC2034
# Sourced: the repo this pod's number stands for.
read -ra repos <<<"$REPOS"
index=${HOSTNAME##*-}
repo=${repos[$index]}
