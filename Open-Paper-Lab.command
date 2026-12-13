#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null && command -v fnm >/dev/null; then
  eval "$(fnm env --shell zsh)"
  fnm use 24
fi
ready() {
  curl --noproxy '*' -fsS --max-time 2 "$address" 2>/dev/null | grep -q '<title>Polymarket Paper Lab'
}
# An old preview can still serve HTML after it has lost its recorder connection.
export PAPER_LAB_PORT=5184
address=http://127.0.0.1:5184/
if ready && ! curl --noproxy '*' -fsS --max-time 17 "${address}api/live" 2>/dev/null | grep -q '"arms"'; then
  export PAPER_LAB_PORT=5185
  address=http://127.0.0.1:5185/
fi
if ready; then
  open "$address"
  exit 0
fi
( for attempt in {1..60}; do
    if ready; then open "$address"; exit 0; fi
    sleep 1
  done ) &
echo "Keep this window open while viewing live results. Closing it leaves the cloud tests running."
if [[ "$PAPER_LAB_PORT" == 5185 ]]; then
  exec npm run live -- --bypass-lock
fi
exec npm run live
