#!/usr/bin/env bash
# Read-only checks of a deployed NEXORA URL: health, readiness, the app shell,
# client-side routes, asset caching, security headers and CORS. Sends only GET
# requests; creates, changes and signs nothing.
#
#   scripts/cloud-run-smoke.sh https://nexora-123456789.asia-south1.run.app
set -uo pipefail
URL="${1:?usage: $0 https://SERVICE_URL}"
URL="${URL%/}"
fail=0
check() { # name, expected, actual
  if [[ "$3" == "$2" ]]; then echo "✔ $1"; else echo "✘ $1 (expected $2, got $3)"; fail=1; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@"; }
header() { curl -s -o /dev/null -w "%header{$2}" --max-time 20 "$1"; }

check "GET /api/health/live is 200" 200 "$(code "$URL/api/health/live")"
check "GET /api/health/ready is 200 (database reachable)" 200 "$(code "$URL/api/health/ready")"
health=$(curl -s --max-time 20 "$URL/api/health")
check "health reports status ok" '"ok"' "$(grep -o '"status":"[a-z]*"' <<<"$health" | head -1 | cut -d: -f2)"
check "GET / serves the app" 200 "$(code "$URL/")"
check "GET /demo (client-side route) serves the app" 200 "$(code "$URL/demo")"
check "index.html is revalidated on every visit" no-cache "$(header "$URL/" cache-control)"
asset=$(curl -s --max-time 20 "$URL/" | grep -oE '/assets/[^"]+\.js' | head -1)
if [[ -n "$asset" ]]; then
  check "hashed assets are cached for a year" 'public, max-age=31536000, immutable' "$(header "$URL$asset" cache-control)"
else
  echo "✘ no /assets/*.js referenced by index.html"; fail=1
fi
check "unknown API path is 404" 404 "$(code "$URL/api/no-such-route")"
check "API needs a token" 401 "$(code "$URL/api/auth/me")"
check "X-Content-Type-Options header" nosniff "$(header "$URL/api/health" x-content-type-options)"
check "X-Frame-Options header" DENY "$(header "$URL/api/health" x-frame-options)"
check "Content-Security-Policy restricts scripts to the app's origin" true \
  "$([[ "$(header "$URL/" content-security-policy)" == *"script-src 'self'"* ]] && echo true || echo false)"
check "Referrer-Policy header" no-referrer "$(header "$URL/api/health" referrer-policy)"
check "CORS allows the service's own origin" "$URL" \
  "$(curl -s -o /dev/null -w '%header{access-control-allow-origin}' -H "Origin: $URL" "$URL/api/health")"
check "CORS refuses other origins" "" \
  "$(curl -s -o /dev/null -w '%header{access-control-allow-origin}' -H 'Origin: https://example.invalid' "$URL/api/health")"
if [[ "$URL" == https://* ]]; then
  check "HSTS on HTTPS responses" true \
    "$([[ "$(header "$URL/api/health" strict-transport-security)" == max-age=* ]] && echo true || echo false)"
  check "plain HTTP is redirected or refused" true \
    "$([[ "$(code "${URL/https:/http:}/")" =~ ^(301|302|307|308|000|403|404)$ ]] && echo true || echo false)"
fi

if (( fail )); then echo "Some checks failed."; exit 1; fi
echo "All checks passed for $URL"
