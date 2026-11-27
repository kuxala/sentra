#!/usr/bin/env bash
# Fast, read-only snapshot of what a hackathon project actually contains.
#   bash project_pulse.sh [project_dir]
# Output is a list of LEADS, not a verdict: open the flagged files and try to run the
# demo path yourself before believing any claim about what works.
set -u
cd "${1:-.}" || exit 1
PRUNE='-name .git -o -name node_modules -o -name .venv -o -name venv -o -name dist -o -name build -o -name .next -o -name __pycache__ -o -name target -o -name vendor'
SRC='\.(py|js|jsx|ts|tsx|go|rs|java|kt|swift|rb|php|cs|html|css|vue|svelte|sol|ipynb)$'
files() { find . \( $PRUNE \) -prune -o -type f -print 2>/dev/null; }

echo "== PROJECT: $(pwd)"
echo
echo "== GIT (momentum; claims in chat are not commits)"
if git rev-parse --git-dir >/dev/null 2>&1; then
  echo "branch: $(git branch --show-current 2>/dev/null)   commits: $(git rev-list --count HEAD 2>/dev/null)   uncommitted files: $(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
  echo "last commits:"; git log -12 --pretty='  %cr | %an | %s' 2>/dev/null
  echo "most-touched files (last 30 commits):"; git log -30 --name-only --pretty=format: 2>/dev/null | grep -v '^$' | sort | uniq -c | sort -rn | head -8
else
  echo "not a git repo -> nothing is backed up and a submission link does not exist yet"
fi
echo
echo "== SIZE (source lines by top-level folder)"
files | grep -E "$SRC" | while read -r f; do printf '%s %s\n' "$(echo "$f" | cut -d/ -f2)" "$(wc -l < "$f")"; done \
  | awk '{n[$1]+=$2; c[$1]++} END {for (k in n) printf "  %-24s %6d lines  %3d files\n", k, n[k], c[k]}' | sort -k2 -rn | head -12
echo
echo "== STUBS AND FAKES (each one is a place the demo may be pretending)"
files | grep -E "$SRC" | xargs grep -nEi 'TODO|FIXME|HACK|XXX|hard-?coded|mock|stub|placeholder|lorem ipsum|not implemented|NotImplemented|fake|dummy|coming soon' 2>/dev/null | cut -c1-170 | head -30
echo
echo "== HOW IT RUNS"
[ -f package.json ] && { echo "package.json scripts:"; grep -A12 '"scripts"' package.json | head -14; }
[ -f Makefile ] && { echo "Makefile targets:"; grep -E '^[a-zA-Z0-9_-]+:' Makefile | head -10; }
for f in Dockerfile docker-compose.yml compose.yaml Procfile vercel.json netlify.toml fly.toml render.yaml railway.json; do [ -e "$f" ] && echo "deploy/run config present: $f"; done
find . \( $PRUNE \) -prune -o -type f \( -name 'requirements*.txt' -o -name pyproject.toml -o -name go.mod -o -name Cargo.toml \) -print 2>/dev/null | head -5 | sed 's/^/dependency manifest: /'
grep -nEi 'run|start|install|usage|localhost|http://' README* 2>/dev/null | head -8
echo
echo "== EXTERNAL DEPENDENCIES THE DEMO NEEDS LIVE (keys, network, paid APIs)"
files | grep -E "$SRC" | xargs grep -nEoh 'process\.env\.[A-Z0-9_]+|os\.environ\[["'"'"'][A-Z0-9_]+|os\.getenv\(["'"'"'][A-Z0-9_]+|import\.meta\.env\.[A-Z0-9_]+' 2>/dev/null | sed -E 's/^[0-9]+://' | sort | uniq -c | sort -rn | head -12
ls .env .env.local .env.example 2>/dev/null | sed 's/^/env file: /'
echo
echo "== SUBMISSION ASSETS"
files | grep -Ei 'demo|pitch|slides|deck|video|judg|rubric|criteria|submission|devpost' | head -12
[ -z "$(files | grep -Ei 'demo|pitch|slides|deck|video' | head -1)" ] && echo "no demo script, deck or video found"
ls README* 2>/dev/null | head -1 | while read -r r; do echo "README: $(wc -l < "$r") lines"; done
