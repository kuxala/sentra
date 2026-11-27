# Direct verification commands

Checking the registry or the repository is faster and more reliable than reading about it. Replace the capitalised placeholders. All commands are read-only.

## What the project actually uses
```bash
cat package.json; ls package-lock.json pnpm-lock.yaml yarn.lock 2>/dev/null     # JS
npm ls PACKAGE                                                                   # resolved version and who depends on it
cat pyproject.toml requirements*.txt 2>/dev/null; pip show PACKAGE               # Python
python3 --version; node --version; go version; rustc --version                   # runtimes
```

## npm
```bash
npm view PACKAGE version                               # latest
npm view PACKAGE versions --json                       # all versions
npm view PACKAGE@VERSION engines peerDependencies dependencies --json
npm view PACKAGE time --json                           # release dates (is it maintained?)
npm view PACKAGE repository.url license
```

## PyPI
```bash
pip index versions PACKAGE
curl -s https://pypi.org/pypi/PACKAGE/json | python3 -c "import json,sys; i=json.load(sys.stdin)['info']; print(i['version'], i['requires_python']); print(i['requires_dist'])"
curl -s https://pypi.org/pypi/PACKAGE/VERSION/json | python3 -c "import json,sys; [print(f['filename']) for f in json.load(sys.stdin)['urls']]"   # which wheels exist: platform, arch, Python tag
```
No wheel for the user's platform and Python version means a source build, which may need a compiler and system libraries.

## Go, Rust, containers
```bash
go list -m -versions MODULE
curl -s https://crates.io/api/v1/crates/CRATE -H 'User-Agent: research-check' | python3 -m json.tool | head -40
docker buildx imagetools inspect IMAGE:TAG             # architectures published (amd64, arm64)
```

## GitHub repositories (needs `gh`)
```bash
gh api repos/OWNER/REPO --jq '{pushed_at, archived, license: .license.spdx_id, stars: .stargazers_count, open_issues: .open_issues_count, default_branch}'
gh release list -R OWNER/REPO -L 5                     # cadence and latest release
gh release view TAG -R OWNER/REPO                      # release notes: breaking changes, minimum versions
gh search issues "KEYWORD" --repo OWNER/REPO --state open --limit 10    # known problems with the thing you need
gh api "repos/OWNER/REPO/contents/PATH?ref=TAG" --jq .content | base64 -d   # read a file at an exact version
```
Without `gh`: `https://raw.githubusercontent.com/OWNER/REPO/TAG/PATH` for a file at a version; the releases and issues pages in a browser or fetch tool.

Reading the README, CHANGELOG and docs **at the tag in use** is the single most reliable way to settle "does version X support Y".

## Models (Hugging Face Hub)
```bash
curl -s https://huggingface.co/api/models/ORG/MODEL | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('gated'), d.get('cardData',{}).get('license'), d.get('tags'))"
curl -s https://huggingface.co/api/models/ORG/MODEL/tree/main | python3 -c "import json,sys; [print(f.get('size'), f['path']) for f in json.load(sys.stdin)]"   # file sizes = download and rough memory floor
```
The model card is the primary source for licence, intended use, context length and prompt format. File size on disk is a floor for memory, not the requirement: add runtime overhead and context-dependent buffers, and label the total an Estimate until the model is loaded.

## Papers
```bash
curl -s "https://export.arxiv.org/api/query?id_list=ARXIV_ID"                      # versions, dates, abstract
curl -s "https://api.semanticscholar.org/graph/v1/paper/arXiv:ARXIV_ID?fields=title,year,venue,citationCount,openAccessPdf"
```
Then read the evaluation section and the limitations, and check whether code is released and whether its repository reproduces the headline table.

## HTTP APIs
```bash
curl -sI https://api.example.com/v1/RESOURCE                          # reachable, auth scheme, rate-limit headers
curl -s https://api.example.com/openapi.json | python3 -m json.tool | head -80    # machine-readable capability list, when published
```
Call an endpoint with real credentials only when the user has provided them for that purpose, and only with read-only requests.

## Local hardware
```bash
# macOS
sysctl -n machdep.cpu.brand_string hw.memsize hw.ncpu; system_profiler SPHardwareDataType SPDisplaysDataType | head -40
# Linux
lscpu | head -20; free -h; nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv
```

## Cheapest proof of all: a throwaway spike
When docs are ambiguous, a ten-line script in a temporary directory with the exact versions pinned settles it. Record the versions, the command and the output; that is a Verified claim. Keep spikes out of the user's project tree.
