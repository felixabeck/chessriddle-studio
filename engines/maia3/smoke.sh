#!/usr/bin/env bash
# Runs a built engine through one UCI exchange. Usage: smoke.sh <executable>
set -euo pipefail
output="$(printf '%s\n' uci isready 'setoption name UCI_Elo value 1100' 'setoption name MultiPV value 3' 'position startpos moves e2e4' 'go movetime 100' quit | "$1" | tr -d '\r')"
printf '%s\n' "$output"
grep -q '^uciok$' <<<"$output"
grep -q '^readyok$' <<<"$output"
[ "$(grep -c '^info depth 1 multipv [123] score cp ' <<<"$output")" = 3 ]
grep -Eq '^bestmove [a-h][1-8][a-h][1-8]$' <<<"$output"
