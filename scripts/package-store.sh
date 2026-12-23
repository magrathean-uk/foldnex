#!/usr/bin/env bash
# Build the Chrome Web Store archive from the commit that carries the version's tag.
#
#   scripts/package-store.sh           refuses uncommitted changes and an untagged commit
#   scripts/package-store.sh --trial   takes the present commit and puts it in the file name
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_DIR}"

usage="Usage: scripts/package-store.sh [--trial]"
TRIAL=false
case "$#:${1-}" in
  0:) ;;
  1:--trial) TRIAL=true ;;
  *) echo "${usage}" >&2; exit 2 ;;
esac

# Everything below reads the commit, never the folder, so the archive can be traced to it.
COMMIT="$(git rev-parse --verify 'HEAD^{commit}')"
VERSION="$(node -p 'JSON.parse(process.argv[1]).version' "$(git show "${COMMIT}:manifest.json")")"
NAME="foldnex-${VERSION}"
CHANGES="$(git status --porcelain)"

if [[ "${TRIAL}" == true ]]; then
  NAME="${NAME}-trial-$(git rev-parse --short "${COMMIT}")"
  if [[ -n "${CHANGES}" ]]; then
    echo "Warning: changes that are not committed are not in this archive." >&2
  fi
else
  if [[ -n "${CHANGES}" ]]; then
    echo "The folder holds changes that are not committed. Commit them, or build a trial with --trial." >&2
    exit 1
  fi
  TAGGED="$(git rev-parse --verify --quiet "refs/tags/${VERSION}^{commit}" || true)"
  if [[ "${TAGGED}" != "${COMMIT}" ]]; then
    echo "This commit is not the tag ${VERSION}. Check out the tag, or build a trial with --trial." >&2
    exit 1
  fi
fi

OUTPUT_DIR="dist"
ARCHIVE="${OUTPUT_DIR}/${NAME}.zip"
CHECKSUM="${ARCHIVE}.sha256"

FILES=(
  manifest.json
  LICENSE
  background.js
  tokens.css
  popup.html
  popup.css
  popup.js
  options/options.html
  options/options.css
  options/options.js
  src/ai-engine.js
  src/background-classifier.js
  src/cache-engine.js
  src/click-budget.js
  src/debug-trace.js
  src/duplicates.js
  src/effective-behaviour.js
  src/embedder.js
  src/group-policy.js
  src/group-state.js
  src/grouper.js
  src/label-vocabulary.js
  src/late-plan.js
  src/local-engine.js
  src/locked-groups.js
  src/operation-state.js
  src/planner.js
  src/provider-usage.js
  src/result-text.js
  src/run-quality.js
  src/run-record.js
  src/run-scope.js
  src/settings.js
  src/shortcuts.js
  src/site-clusterer.js
  src/strip.js
  src/toolbar.js
  src/window-memory.js
  icons/icon16.png
  icons/icon32.png
  icons/icon48.png
  icons/icon128.png
  icons/material-symbols-rounded.ttf
  icons/material-symbols-LICENSE.txt
  models/potion-base-4M.int8.bin
  models/potion-base-4M.json
  models/potion-base-4M-LICENSE.txt
)

for file in "${FILES[@]}"; do
  if ! git cat-file -e "${COMMIT}:${file}" 2>/dev/null; then
    echo "Missing required package file: ${file}" >&2
    exit 1
  fi
done

mkdir -p "${OUTPUT_DIR}"
rm -f "${ARCHIVE}" "${CHECKSUM}"
# Git gives every file the time of the commit and stores the commit as the archive's
# comment. A zip holds local times, so a fixed time zone keeps the bytes the same.
TZ=UTC git archive --format=zip --output="${ARCHIVE}" "${COMMIT}" "${FILES[@]}"
unzip -tq "${ARCHIVE}"
{
  echo "# commit ${COMMIT}"
  shasum -a 256 "${ARCHIVE}"
} > "${CHECKSUM}"

echo "Created ${ARCHIVE} from commit ${COMMIT}"
echo "Created ${CHECKSUM}"
