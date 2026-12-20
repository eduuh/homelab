#!/usr/bin/env bash
# Checks the rendered cluster/apps for the wira360 web apps: each host routes
# to its app, the private ones sit behind Authentik, and blog serves eduuh.com
# without drafts.
set -euo pipefail
cd "$(dirname "$0")/.."

rendered=$(kubectl kustomize cluster/apps)
fail=0

check() {
  local host=$1 app=$2 protected=$3
  local ingress
  ingress=$(yq -r "select(.kind == \"Ingress\" and .metadata.namespace != \"authentik\")
    | select(.spec.rules[].host == \"$host\")" <<<"$rendered")
  if [[ $(yq -r ".spec.rules[] | select(.host == \"$host\") | .http.paths[0].backend.service.name" <<<"$ingress") != "$app" ]]; then
    echo "FAIL $host does not route to $app"; fail=1; return
  fi
  local auth
  auth=$(yq -r '.metadata.annotations["nginx.ingress.kubernetes.io/auth-url"] // ""' <<<"$ingress")
  if [[ $protected == yes && -z $auth ]]; then
    echo "FAIL $host is not behind Authentik"; fail=1
  elif [[ $protected == no && -n $auth ]]; then
    echo "FAIL $host is unexpectedly behind Authentik"; fail=1
  else
    echo "ok   $host -> $app (auth: $protected)"
  fi
}

check hotspot.eduuh.com hotspot-web no
check portfolio.eduuh.com portfolio-web no
check work.eduuh.com personal-web no
check dsa.eduuh.com dsa-web no
check money.eduuh.com trading-web yes
check money.wira360.com trading-web yes
check docs.eduuh.com docs-web yes
check docs.wira360.com docs-web yes
check eduuh.com blog-web no

drafts=$(yq -r 'select(.kind == "Deployment" and .metadata.name == "blog-web")
  | .spec.template.spec.containers[] | select(.name == "web")
  | .env[] | select(.name == "SHOW_DRAFTS") | .value' <<<"$rendered")
if [[ $drafts == true ]]; then
  echo "FAIL blog-web sets SHOW_DRAFTS=true"; fail=1
else
  echo "ok   blog-web SHOW_DRAFTS=${drafts:-unset}"
fi

exit $fail
