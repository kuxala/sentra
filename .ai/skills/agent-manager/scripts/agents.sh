#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
agents.sh list                      panes in the current tmux session (id, program, title, busy/idle)
agents.sh list-all                  panes in every tmux session
agents.sh read <pane> [lines]       last N non-empty lines of a pane (default 40)
agents.sh history <pane> [lines]    scrollback, last N lines (default 300)
agents.sh status <pane>             busy | idle
agents.sh send <pane> <message>     type the message into the pane and press Enter
agents.sh wait-idle <pane> [secs]   block until the pane is idle (default timeout 600s)
EOF
}

BUSY_PATTERN='esc to interrupt|esc interrupt|Thinking…|Working \(|⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏'

pane_status() {
  local screen background
  screen=$(tmux capture-pane -p -t "$1" | tail -15)
  background=$(printf '%s\n' "$screen" | grep -oE '↓ [0-9]+ subagents?' | sed 's/↓ //' | head -1 || true)
  if printf '%s\n' "$screen" | grep -qE "$BUSY_PATTERN"; then
    echo busy
  elif [ -n "$background" ]; then
    echo "idle+bg($background)"
  else
    echo idle
  fi
}

list_panes() {
  local scope=("$@")
  tmux list-panes "${scope[@]}" -F '#{session_name}:#{window_index}.#{pane_index}|#{pane_id}|#{pane_current_command}|#{pane_title}' |
    while IFS='|' read -r addr id cmd title; do
      case "$cmd" in
        zsh|bash|sh|fish) state=shell ;;
        *) state=$(pane_status "$id") ;;
      esac
      printf '%-24s %-5s %-10s %-6s %s\n' "$addr" "$id" "$cmd" "$state" "$title"
    done
}

cmd=${1:-}
case "$cmd" in
  list) list_panes -s ;;
  list-all) list_panes -a ;;
  read) tmux capture-pane -p -t "$2" | grep -v '^[[:space:]]*$' | tail -n "${3:-40}" ;;
  history) tmux capture-pane -p -t "$2" -S -"${3:-300}" | grep -v '^[[:space:]]*$' ;;
  status) pane_status "$2" ;;
  send)
    [ $# -ge 3 ] || { usage; exit 1; }
    tmux send-keys -t "$2" -l "$3"
    sleep 0.5
    tmux send-keys -t "$2" Enter
    ;;
  wait-idle)
    deadline=$(( $(date +%s) + ${3:-600} ))
    until [ "$(pane_status "$2")" = idle ]; do
      [ "$(date +%s)" -ge "$deadline" ] && { echo timeout; exit 1; }
      sleep 5
    done
    echo idle
    ;;
  *) usage; exit 1 ;;
esac
