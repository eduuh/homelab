# shellcheck shell=bash
# Sourced by the scripts that install the inverter's and the batteries' readers. Those
# programs are in github.com/eduuh/inverter-view, folder reader/, with their tests.
#
# To deploy a newer one: put its commit here, then run the deploy script.
INVERTER_VIEW_COMMIT=6827187930e5dcf90f500e0fb5a4b9df4f961ba9

# Downloads the named readers into $READERS. All of them before anything is installed, so
# that a failed download stops the script and leaves the running ones as they are.
fetch_readers() {
  READERS=$(mktemp -d)
  trap 'rm -rf "$READERS"' EXIT
  local name
  for name in "$@"; do
    curl -fsSL --retry 2 -o "$READERS/$name" \
      "https://raw.githubusercontent.com/eduuh/inverter-view/$INVERTER_VIEW_COMMIT/reader/$name"
  done
}
