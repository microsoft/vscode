#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

NEW_TAG="${1:-}"
JSON="action-studio/upstream.json"
BRANCH="action-studio"

if ! [[ "$NEW_TAG" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Uso: $0 <nova-tag> (estavel, ex: 1.100.0)" >&2
  exit 1
fi

OLD_TAG="$(sed -n 's/.*"tag"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$JSON")"

if [ -z "$OLD_TAG" ] || [ "$OLD_TAG" = "__TAG__" ]; then
  echo "Tag atual invalida em $JSON" >&2
  exit 1
fi

if [ "$OLD_TAG" = "$NEW_TAG" ]; then
  echo "Ja esta em $NEW_TAG" >&2
  exit 1
fi

if ! git remote get-url upstream >/dev/null 2>&1; then
  git remote add upstream https://github.com/microsoft/vscode.git
fi

git fetch upstream --tags

for t in "$OLD_TAG" "$NEW_TAG"; do
  if ! git rev-parse -q --verify "refs/tags/$t^{commit}" >/dev/null; then
    echo "Tag $t nao existe" >&2
    exit 1
  fi
done

git checkout "$BRANCH"

if ! git rebase --onto "$NEW_TAG" "$OLD_TAG" "$BRANCH"; then
  cat >&2 <<MSG

Conflito no rebase para $NEW_TAG.
1. Resolva os conflitos e rode: git add <arquivos>
2. Rode: git rebase --continue
3. Depois atualize $JSON com a tag $NEW_TAG e faca commit:
   ./action-studio/scripts/update-upstream.sh $NEW_TAG
   (ou edite o JSON manualmente se o rebase ja terminou)
Para desistir: git rebase --abort
MSG
  exit 1
fi

printf '{"tag": "%s"}\n' "$NEW_TAG" > "$JSON"
git add "$JSON"
git commit -m "tooling: upstream ${NEW_TAG}"

echo "Rebase concluido em $NEW_TAG"
