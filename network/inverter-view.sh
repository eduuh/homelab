# shellcheck shell=bash
# Sourced by the scripts that install something from github.com/eduuh/inverter-view: the
# readers of the inverters and the batteries, and the container they run in.
#
# To deploy a newer one: put its commit here, then run the deploy script. What sun.eduuh.com
# runs in the cluster has a pin of its own, in cluster/monitoring/solar-settings.yaml.
INVERTER_VIEW_COMMIT=77633fd413d980cf8f599942d5965c275b66387a

# Downloads that commit, and sets $INVERTER_VIEW to its folder. All of it before anything is
# installed, so that a failed download stops the script and leaves what runs as it is.
fetch_inverter_view() {
  INVERTER_VIEW=$(mktemp -d)
  trap 'rm -rf "$INVERTER_VIEW"' EXIT
  curl -fsSL --retry 2 -o "$INVERTER_VIEW/repo.tgz" \
    "https://codeload.github.com/eduuh/inverter-view/tar.gz/$INVERTER_VIEW_COMMIT"
  tar -xzf "$INVERTER_VIEW/repo.tgz" -C "$INVERTER_VIEW" --strip-components=1
}
