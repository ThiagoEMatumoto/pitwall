# Trabalho compartilhado no Pitwall

Este guia atende ao Codex e ao Claude Code. Antes de editar, confira a branch, o worktree e as alterações locais. Leia o objetivo e as decisões da feature no Pitwall quando disponíveis. Para trabalhar em paralelo, atribua áreas distintas às sessões. Use worktrees separados quando duas sessões precisarem editar os mesmos arquivos.

## Passagem de bastão

No menu da sessão, escolha **Passar o bastão** e selecione o destino em **Abrir com**. Revise o briefing antes de confirmar. Inclua o objetivo, decisões, branch e worktree, arquivos em andamento, testes executados e o próximo passo. Deixe credenciais e histórico privado fora do repositório.

Pause a sessão de origem antes de transferir. Uma troca entre Claude e Codex abre um terminal novo e precisa de início manual. O Codex abre no terminal. O chat e a retomada exigem uma conversa local identificada pelo Pitwall. O briefing mantém o contexto entre provedores. A conversa nativa continua no provedor original.

Para transferir uma equipe, aguarde a descoberta das ferramentas pelo cliente MCP. Se a conexão falhar, confira a sessão que ainda lidera a equipe antes de tentar de novo. Use as ferramentas MCP do Pitwall para acompanhar filhas de outro provedor.

## Validação local

- Use a versão do Node em `.nvmrc`. Rode `npm ci` em um checkout limpo. Para testes no Node, compile os módulos nativos com `npm rebuild better-sqlite3 node-pty`.
- Rode `npm run typecheck`, `npm run lint:tokens` e `npm run test:unit`. Uma suíte por vez limita o consumo de memória.
- Para Electron, rode `npm run rebuild:native`, seguido de `npm run build`. Mantenha dependências separadas das usadas nos testes de Node quando possível.
- Para abrir a janela com atualização ao vivo, use `npm run dev`. Mudanças no processo principal ou no preload exigem reiniciar a prévia.
- Para automatizar a interface, leia [.claude/skills/drive-app/SKILL.md](.claude/skills/drive-app/SKILL.md). Use perfis descartáveis e `CM_DRIVE_SAFE=1`. O cenário `node --import tsx e2e/scenarios/baton-roundtrip.ts` testa a troca de provedor com quatro filhas, CLIs simuladas e o servidor MCP real do app. Use também `node --import tsx e2e/scenarios/codex-resume.ts` para validar a retomada, o Chat e o briefing sem crédito de modelo.
- Revise capturas, erros do console e medições de desempenho. Ao entregar o trabalho, registre o commit testado e as verificações pendentes no briefing da sessão.
