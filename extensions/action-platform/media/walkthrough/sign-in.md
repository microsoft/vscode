# Entrar na Action Platform

1. Execute **Action Platform: Entrar** ou clique no item da barra de status.
2. Informe a URL do servidor da plataforma, se `actionPlatform.serverUrl` estiver vazio.
3. O navegador abre a página de confirmação e o código vai para a área de transferência. Confirme o código.
4. O editor emite um token com o escopo de `actionPlatform.tokenScope` e mostra conta, organização e servidor na barra de status.

Quando o token expira ou é revogado, a sessão é removida e o editor pede um novo login.
