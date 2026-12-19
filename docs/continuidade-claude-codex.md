# Continuar o mesmo trabalho com Claude Code e Codex

## Plano executado na versão 0.97.0

O Pitwall mantém o repositório, o diretório de trabalho, a feature e a equipe. O [guia do projeto](../AGENTS.md) também é referenciado por [CLAUDE.md](../CLAUDE.md). Combine os mesmos critérios de aceite e testes para os dois agentes. Modelos diferentes podem escolher caminhos e produzir resultados diferentes.

| Etapa | O que verificar |
| --- | --- |
| Abrir uma sessão | Em **Projetos**, escolha o repositório ou use **Ctrl+N**. Selecione Claude Code ou Codex e confira as permissões. A sessão rápida também oferece os dois agentes. Nova aba e divisão de tela herdam o agente ativo. |
| Acompanhar o Codex | A sessão abre no terminal para login, confiança na pasta e permissões. Use **Mudar para Chat** para ler as mensagens. O terminal continua aberto. O Chat mostra até 100 mensagens públicas dos 2 MiB finais, com limites de tamanho. |
| Trocar de agente | Pause a origem, escolha **Passar o bastão** e selecione o destino em **Abrir com**. Leia o resumo e corrija as lacunas. Clique em **Subir a sucessora**. Confira a pasta no terminal e aguarde a confirmação do Pitwall antes de enviar trabalho. |
| Retomar a mesma conversa | Em **Projetos → Retomar Codex**, escolha uma das 50 conversas encerradas mais recentes. O Pitwall reabre o histórico identificado na pasta original, preservando as restrições de planejamento. Uma conversa aberta no Pitwall não aparece para retomada. |

## O que acompanha o bastão

O primeiro resumo em cada direção usa dados locais e funciona mesmo sem cota do agente de origem. O texto inclui trechos recentes, propósito, objetivos, dados da delegação e pendências quando disponíveis. A consulta ao Git mostra o diretório, a branch, o commit e até 12 caminhos modificados. Os nomes de verificações encontrados no histórico não comprovam sucesso. Registre os resultados, o próximo passo e qualquer decisão ainda em aberto. Revise informações sensíveis antes de enviar o briefing.

O histórico nativo fica no provedor original. O destino recebe o briefing aprovado e aguarda início manual na troca entre provedores. Se o resumo falhar, escreva o contexto ou use **Recuperar briefing anterior** quando disponível na sessão Codex. A janela mantém até 16 briefings na memória por até 24 horas. Um reinício elimina essa cópia.

A troca confere a pasta de início registrada e preserva o modo de planejamento. A equipe passa ao destino após a descoberta autenticada das ferramentas MCP. **Cancelar e fechar a nova sessão** preserva a origem. Após cinco minutos sem conexão, a equipe fica na origem e o terminal sem vínculos permanece aberto. Filhas interrompidas não retomam sozinhas. Confira a equipe no mapa e retome cada pendência uma única vez. Se houver trabalho paralelo nos mesmos arquivos, separe os worktrees.

## Memória opcional do projeto

O piloto lê notas de uma instância local do [ai-memory 3.7.5](https://github.com/akitaonrails/ai-memory/releases/tag/v3.7.5) com autenticação, transporte HTTP sem estado e endpoint em `127.0.0.1`. O Pitwall não instala hooks nem importa conversas. Sem configuração, a consulta fica desativada.

Para habilitar, crie `ai-memory.json` no diretório de dados do aplicativo, fora do Git. No Linux, use o mesmo proprietário do Pitwall e permissões `0600`. Substitua a porta, o token, a pasta canônica da raiz do repositório, o workspace e o projeto pelos valores locais. Evite mapear um repositório mais de uma vez.

```json
{
  "enabled": true,
  "port": 49374,
  "token": "<substitua pelo token local>",
  "projects": [
    { "path": "/caminho/absoluto/repositorio", "workspace": "demo", "project": "app" }
  ]
}
```

Abra **Consultar memória do projeto** durante a passagem. Digite uma busca curta, confira as fontes, selecione as notas desejadas e clique em **Adicionar ao briefing**. A data exibida é a da consulta. A busca fica restrita a notas autorais em `notes/` no projeto autorizado. Resultados globais são descartados. O serviço pode ficar desligado durante uma passagem normal.

## Limites e validação

- O Codex continua experimental. A identificação foi testada com a CLI 0.179.0. Ela depende do marcador de origem fornecido pela CLI, do cabeçalho do histórico local e da pasta de trabalho. Sem correspondência confiável, inclusive em sessões anteriores à versão 0.97.0, a retomada fica indisponível. Nunca selecione uma conversa pela pasta mais recente. Evite abrir o mesmo histórico em outro terminal ao mesmo tempo.
- O Codex usa o terminal para confirmações. A retomada é manual. Filhas autônomas no Codex ficam em modo de leitura. O limite de aprovação de cada CLI continua valendo.
- Use [drive-app](../.claude/skills/drive-app/SKILL.md) com perfis descartáveis. Execute [criação de sessão](../e2e/scenarios/create-provider-session.ts), [retomada](../e2e/scenarios/codex-resume.ts) e [troca com quatro filhas](../e2e/scenarios/baton-roundtrip.ts). Repita com as CLIs reais em uma pasta de teste antes de transferir uma equipe de produção.
