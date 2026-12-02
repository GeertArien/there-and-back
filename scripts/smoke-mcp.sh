#!/usr/bin/env bash
# Smoke test of the MCP server against a running instance, with the fixture
# geo providers (ROUTING_PROVIDER=fixture GEOCODING_PROVIDER=fixture), so no
# network is needed. Used by CI on the built image; handy locally too.
#
#   scripts/smoke-mcp.sh http <base-url> <token>    e.g. http://localhost:3000 ci-token
#   scripts/smoke-mcp.sh stdio <command...>         e.g. docker exec -i there-and-back node packages/mcp/dist/index.js
#
# Needs curl and jq.
set -euo pipefail

PROTOCOL="2025-06-18"
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"'"$PROTOCOL"'","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}'
INITIALIZED='{"jsonrpc":"2.0","method":"notifications/initialized"}'
LIST='{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

smoke_http() {
  local base="$1" token="$2" url sid
  url="$base/api/mcp"
  local headers=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer $token")

  # initialize answers with the session id in a header; every later call sends it back.
  sid=$(curl -sS -D - -o /dev/null -X POST "$url" "${headers[@]}" -d "$INIT" |
    tr -d '\r' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}')
  [ -n "$sid" ] || fail "initialize gave no mcp-session-id"
  echo "session: $sid"
  headers+=(-H "mcp-session-id: $sid" -H "mcp-protocol-version: $PROTOCOL")
  rpc() { curl -sS -X POST "$url" "${headers[@]}" -d "$1"; }

  rpc "$INITIALIZED" >/dev/null

  local tools
  tools=$(rpc "$LIST")
  echo "$tools" | jq -e '.result.tools | map(.name) | index("create_itinerary")' >/dev/null ||
    fail "tools/list has no create_itinerary: $tools"
  echo "tools/list: $(echo "$tools" | jq '.result.tools | length') tools, create_itinerary among them"

  # A trip from Antwerp, then an itinerary with two places from the fixture,
  # looked up by name. Every leg must have a distance.
  local trip trip_id
  trip=$(rpc '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_trip","arguments":{"title":"Smoke","origin":{"name":"Antwerp","country":"BE"},"totalNights":5}}}')
  trip_id=$(echo "$trip" | jq -er '.result.content[0].text | fromjson | .trip.id') || fail "create_trip: $trip"
  echo "create_trip: $trip_id"

  local itinerary args
  args=$(jq -nc --arg tripId "$trip_id" '{tripId: $tripId, name: "Smoke", theme: "Two fixture places.", stops: [
    {placeName: "Canterbury", country: "GB", nights: 2, reason: "Cathedral."},
    {placeName: "Bath", country: "GB", nights: 3, reason: "Baths."}]}')
  itinerary=$(rpc "$(jq -nc --argjson args "$args" '{jsonrpc: "2.0", id: 4, method: "tools/call", params: {name: "create_itinerary", arguments: $args}}')")
  echo "$itinerary" | jq -e '.result.isError != true' >/dev/null || fail "create_itinerary: $itinerary"
  echo "$itinerary" | jq -e '.result.content[0].text | fromjson | .itinerary.summary.legs | length == 3 and all(.distanceKm != null)' >/dev/null ||
    fail "create_itinerary legs without distances: $itinerary"
  echo "create_itinerary legs:"
  echo "$itinerary" | jq -r '.result.content[0].text | fromjson | .itinerary.summary.legs[] | "  \(.fromName) -> \(.toName): \(.distanceKm) km, \(.durationMinutes) min"'

  # A browser page (any Origin header) is refused.
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$url" \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer $token" \
    -H 'Origin: https://example.com' -d "$INIT")
  [ "$code" = "403" ] || fail "expected 403 for a request with an Origin, got $code"
  echo "Origin header refused: 403"

  curl -sS -o /dev/null -X DELETE "$url" -H "Authorization: Bearer $token" -H "mcp-session-id: $sid"
  echo "/api/mcp OK"
}

smoke_stdio() {
  local out
  # stdin closes after the last line, which ends the program.
  out=$(printf '%s\n%s\n%s\n' "$INIT" "$INITIALIZED" "$LIST" | timeout 60 "$@") || fail "the stdio program failed"
  # stdout carries only the protocol: every line must be JSON.
  echo "$out" | jq -e . >/dev/null || fail "stdout has a line that is not JSON: $out"
  echo "$out" | jq -se 'map(select(.id == 2)) | .[0].result.tools | map(.name) | index("create_itinerary")' >/dev/null ||
    fail "tools/list over stdio has no create_itinerary: $out"
  echo "stdio tools/list: $(echo "$out" | jq -s 'map(select(.id == 2)) | .[0].result.tools | length') tools, create_itinerary among them"
  echo "stdio OK"
}

mode="${1:-}"
shift || true
case "$mode" in
  http) [ $# -eq 2 ] || fail "usage: $0 http <base-url> <token>"; smoke_http "$@" ;;
  stdio) [ $# -ge 1 ] || fail "usage: $0 stdio <command...>"; smoke_stdio "$@" ;;
  *) fail "usage: $0 http <base-url> <token> | stdio <command...>" ;;
esac
