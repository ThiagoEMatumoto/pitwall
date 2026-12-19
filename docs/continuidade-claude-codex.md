# Continuar o mesmo trabalho com Claude Code e Codex

**Plano de implementação.** Preservar tarefa, equipe e regras ao trocar de CLI. Usar os mesmos testes e entregáveis para comparar o resultado. Cada modelo pode escolher um caminho diferente.

## Entregue na versão local 0.96.0

- Em **Projetos**, clique no repositório ou use **Ctrl+N**. Escolha o agente e a permissão. A sessão rápida também oferece os dois provedores. Nova aba na sessão ativa e divisão de tela herdam o agente. O Codex abre no terminal.
- Pause a origem. Em **Passar o bastão**, selecione o destino em **Abrir com**, revise o briefing e clique em **Subir a sucessora**. Se a conversa tiver vínculos, o terminal de conexão aparece antes da transferência. Confira a pasta e responda à CLI. Aguarde a confirmação antes de enviar uma tarefa.
- **Cancelar e fechar a nova sessão** mantém os vínculos na origem e permite corrigir o briefing. Após cinco minutos sem conexão, a equipe fica na origem e a sessão sem vínculos permanece aberta. Encerre uma tentativa antiga apenas se não houver trabalho nela.
- A troca entre provedores confere a pasta de início registrada e preserva a restrição de planejamento. A equipe passa ao destino depois da descoberta autenticada das ferramentas. Filhas interrompidas continuam interrompidas. Retome individualmente apenas as que ainda têm trabalho.
- Na saída do Claude, o primeiro resumo é local e pode omitir partes de uma conversa longa. Na volta do Codex, **Recuperar briefing anterior** reaproveita o texto aprovado na entrada dessa sessão. Complete as mudanças, testes e pendências antes de confirmar. A janela guarda até 16 briefings em memória por no máximo 24 horas. Sem um briefing anterior, escreva o resumo manualmente.
- A conversa nativa e as ferramentas específicas de um provedor continuam separadas. O Pitwall ainda não retoma uma sessão encerrada do Codex. Compare o trabalho pelos testes e entregáveis.

## Próximas etapas

### 1. Criar e trocar sessões

- Em **Nova sessão**, oferecer **Claude Code** e **Codex** pelos mesmos caminhos, incluindo Ctrl+N, Home, Projetos e nova aba. Mostrar diretório, modo de edição e recursos disponíveis antes de abrir. Usar `SpawnSessionDialog.tsx` e [as capacidades do provedor](../shared/agent-providers.ts). Exibir a limitação de chat e retomada nativa do Codex no Pitwall.
- Em **Passar o bastão**, mostrar origem, destino e a lista de filhas, distinguindo as interrompidas. Permitir revisar o briefing e pausar a origem. Abrir o terminal de destino enquanto aguarda a conexão. Se a CLI pedir confiança na pasta ou login, o usuário deve conseguir responder ali.
- Exibir **Aguardando conexão**, **Equipe transferida** ou **Equipe mantida na origem**. Em caso de demora, oferecer **Voltar ao terminal** e **Tentar novamente** na mesma sessão. Preservar o texto aprovado. Nunca confirmar confiança em nome do usuário.

### 2. Compartilhar o contexto de execução

Aplicar o [guia comum](../AGENTS.md), referenciado em [CLAUDE.md](../CLAUDE.md), aos dois adaptadores em `electron/main/services/providers/`.

| Informação | Fonte e regra proposta |
| --- | --- |
| Objetivo, decisões, tentativas, próximo passo e critérios de aceite | Briefing revisado em `BatonDialog.tsx`. Disponibilizar preenchimento local nos dois sentidos, mesmo sem crédito. Marcar lacunas para revisão. |
| Repositório, feature, diretório, branch, commit, arquivos alterados e testes | Registrar antes da troca e conferir novamente em `electron/main/ipc/sessions.ts`. Se o worktree sumiu ou mudou, avisar antes de abrir outro. Identificar testes sem evidência ou anteriores ao commit atual. |
| Responsáveis, permissões e pedidos pendentes | Obter do banco e do MCP do Pitwall. Revalidar em `electron/main/ipc/baton.ts` antes de chamar `transferMother`. Se faltar uma restrição equivalente, oferecer leitura ou revisão manual. |

Salvar uma versão local do briefing por tentativa, com identificador da origem e do destino. Reutilizar a tentativa em caso de repetição. Ao abrir a CLI, entregar o contexto por arquivo privado temporário, sem corpo no comando, nos logs ou no Git. Manter o histórico como referência. Apenas depois da descoberta MCP autenticada do destino e da revalidação dos vínculos, transferir a equipe uma única vez. Separar filhas que escrevem nos mesmos arquivos em worktrees próprios.

### 3. Avaliar o ai-memory em piloto local

O [ai-memory](https://github.com/akitaonrails/ai-memory/blob/main/docs/support-matrix.md) suporta as duas CLIs. Seu [modo gerenciado](https://github.com/akitaonrails/ai-memory/blob/main/docs/managed-workstreams.md) exige um escritor por fluxo e pode configurar hooks automaticamente. Trocar os comandos de inicialização por esse modo conflitaria com manter a origem aberta no Pitwall.

Começar com **Consultar memória do projeto**, desativado por padrão. Usar uma instância local autenticada, com versão fixada e projeto autorizado. O processo principal poderá chamar somente [`memory_query`](https://github.com/akitaonrails/ai-memory/blob/main/docs/ARCHITECTURE.md) nesse projeto. Descartar `global_scope_hits` e resultados de procedência incerta. Mostrar fonte e data dos trechos e incluir apenas os selecionados pelo usuário no briefing enviado ao provedor. Excluir segredos, conversas completas e dados de outros projetos. Sem serviço ou sem resposta, continuar com o briefing local.

## Como validar

1. Abrir cada CLI por cada entrada. Conferir provedor, diretório, permissões e acesso ao MCP.
2. Executar [a ida e volta com quatro filhas](../e2e/scenarios/baton-roundtrip.ts) em perfil descartável. Repetir com as CLIs reais em pasta ainda sem confiança, com espera superior a 30 segundos, reconexão e retorno. Conferir a liderança após cada tentativa, ausência de duplicatas e entrega dos quatro relatórios.
3. Bloquear a troca se a origem estiver ocupada, a permissão mudar ou o worktree sumir. Sem cota na origem ou sem memória, testar a passagem com briefing local. Verificar isolamento entre projetos com duas tarefas simultâneas.
