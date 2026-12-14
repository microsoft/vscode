# Action Studio

Fork customizado do VS Code mantido pela Action Platform. Mudancas nos arquivos do upstream sao minimas; o codigo proprio fica em `action-studio/` e `extensions/action-platform/`.

## Estrategia de branches

- `main`: espelho do upstream (`microsoft/vscode`). Nunca recebe commits nossos.
- `action-studio`: todo o nosso trabalho, rebaseado sobre cada nova tag estavel do VS Code.
- A tag base atual fica em `action-studio/upstream.json`.
- Patches sobre o upstream estao listados em `action-studio/PATCHES.md`.

## Build

```bash
./action-studio/scripts/build.sh              # plataforma atual
./action-studio/scripts/build.sh linux-x64    # alvo explicito
```

Alvos: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`. O script carrega o Node de `.nvmrc` (nvm ou fnm), ativa o pnpm via corepack, roda `pnpm install --frozen-lockfile` e `pnpm run gulp vscode-<alvo>-min`.

## Atualizar o upstream

```bash
./action-studio/scripts/update-upstream.sh <nova-tag>
```

A tag deve ser estavel (`X.Y.Z`). O script busca as tags do upstream, roda `git rebase --onto <nova-tag> <tag-antiga> action-studio` e atualiza `upstream.json`. Em caso de conflito ele para e mostra os passos: resolver, `git rebase --continue` e rodar o script de novo para atualizar o JSON. Depois, revise `PATCHES.md`.

## Desenvolver a extensao da plataforma

A extensao embutida fica em `extensions/action-platform/`.

```bash
./action-studio/scripts/dev.sh
```

O script roda `pnpm run watch` em segundo plano e abre o editor com `./scripts/code.sh`; o watch e encerrado ao sair. Recarregue a janela (`Developer: Reload Window`) para ver as mudancas.

## Branding

Veja `action-studio/branding/README.md`.
