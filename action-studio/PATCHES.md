# Patches sobre o upstream

Cada commit da branch `action-studio` que altera arquivos do VS Code deve estar listado aqui.

| Commit | Objetivo | Arquivos upstream tocados | Risco de conflito |
|---|---|---|---|
| `branding: product.json` | Nome, identificadores e dados do produto | `product.json` | Baixo |
| `tooling: scripts do action-studio` | Scripts de build, dev e atualizacao do upstream | Nenhum | Nenhum |
| `platform: extensao embutida action-platform` | Embutir `extensions/action-platform/` no build | `build/gulpfile.extensions.ts`, `build/npm/dirs.ts`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` | Medio-baixo |
| `branding: remover Copilot e servicos Microsoft` | Tirar do product.json endpoints e permissoes do Copilot e servicos Microsoft | `product.json` | Medio |

## Manutencao

- Todo commit novo que toque arquivo do upstream ganha uma linha nesta tabela, no mesmo PR.
- Liste os arquivos exatos e estime o risco: baixo (arquivo raramente alterado), medio, alto (arquivo muito alterado).
- Prefira codigo novo em `action-studio/` e `extensions/action-platform/` a editar arquivos do upstream.
- Apos cada `update-upstream.sh`, revise a tabela: remova linhas de patches absorvidos pelo upstream e reavalie o risco.
