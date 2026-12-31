#!/bin/bash
# Fetches what is new in the backup on leosrv to this Mac, so that one broken disk
# is not the end of it. launchd runs it daily, see the README. Only whole files
# that are missing here are sent, and nothing is ever deleted: an emptied server
# must not empty the copy.
set -euo pipefail
TO=~/Backups/track-tale
FROM='cd ~/track-tale-backup'
umask 077
mkdir -p "$TO"
cd "$TO"

complain() { osascript -e "display notification \"$1\" with title \"TrackTale backup\""; }

if ssh -o BatchMode=yes -o ConnectTimeout=20 leosrv "$FROM && find db files -type f ! -name '*.part' -printf '%s %p\n'" > .theirs; then
  while read -r size path; do
    [ "$(stat -f %z "$path" 2>/dev/null)" = "$size" ] || echo "$path"
  done < .theirs > .wanted
  if [ -s .wanted ]; then
    ssh -o BatchMode=yes leosrv "$FROM && tar -cf - -T -" < .wanted | tar -xf - || true
  fi
fi

newest=$(ls db/*.dump 2>/dev/null | tail -1 || true)
echo "$(date '+%F %T') newest: ${newest:-none}"
if [ -z "$newest" ] || [ -n "$(find "$newest" -mtime +3)" ]; then
  complain "No new backup for more than three days."
fi
