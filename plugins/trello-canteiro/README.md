# trello-canteiro — o Trello dentro do canteiro (Claude Code)

Faixa acima do prompt do Claude Code: você escolhe quadro, lista e cartão do Trello em menus, aperta Ligar, e a partir daí tudo o que a sessão faz fica registrado no cartão: tempo trabalhado, arquivos mexidos, notas de progresso, sua foto como responsável. Cada sessão do Claude Code tem a sua tarefa; várias pessoas podem trabalhar no mesmo cartão. Cartão de outro quadro (Roadmap, LGPD) ganha um gêmeo no quadro de Tarefas. `/trello relatorio` monta o acompanhamento e as horas do dia.

## Passo a passo para quem está começando

**O que você precisa:** Claude Code (terminal ou extensão do VS Code), `node` no PATH (versão 18 ou mais nova) e uma conta no Trello com acesso à área de trabalho Grupo Rangel (peça o convite ao Luan).

1. **Instalar o complemento** (uma vez por máquina). Abra o Claude Code em qualquer pasta e digite, no prompt:
   ```
   /plugin install trello-canteiro --marketplace oluan-dev/canteiro
   ```
   Se preferir pelo terminal: `claude plugin install trello-canteiro --marketplace oluan-dev/canteiro`.
2. **Reabrir o Claude Code.** Na primeira vez a faixa acima do prompt mostra este passo a passo. Aperte **Entendi** quando quiser; `/trello ajuda` mostra de novo.
3. **Gravar o seu token do Trello** (uma vez por máquina). A faixa mostra um link do Trello: abra, clique em **Permitir**, copie o token (uma sequência longa de letras e números) e digite:
   ```
   /trello configurar <token>
   ```
   O token fica só na sua máquina, em `~/.trello-cli/default/config.json`.
4. **Escolher a tarefa.** Aperte "Trello: escolher tarefa" acima do prompt ou digite `/trello`. Escolha **Quadro**, **Lista** e **Cartão** e aperte **Ligar**. Atalho: `/trello <parte do nome do cartão>`.
5. **Trabalhar.** A faixa fica verde com a tarefa, o tempo e os arquivos. Cada arquivo editado entra no checklist do cartão; ao fim de cada resposta com arquivo mexido sai um comentário de atualização; sua foto aparece no cartão enquanto a sessão está aberta.
6. **Anotar.** Aperte **Nota** na faixa (ou `/trello nota <texto>`) ao concluir um passo. O Claude também registra notas sozinho pela ferramenta `trello_nota`.
7. **Trocar ou encerrar.** Botões **Trocar** e **Encerrar** na faixa, ou `/trello encerrar [texto]`. Fechar o Claude Code também encerra, com o resumo de tempo e arquivos no cartão.
8. **Relatório do dia.** `/trello relatorio` (ou `ontem`, `DD/MM`): horas por tarefa e por pessoa, sessões, o que foi feito e arquivos. `--trello` posta no cartão "📊 Relatórios diários do canteiro". Fica salvo em `~/.trello-cli/canteiro/relatorios/`.

## Comandos

| Comando | O que faz |
|---|---|
| `/trello` | abre os menus para escolher a tarefa |
| `/trello <nome>` | liga direto ao cartão (troca se já houver um) |
| `/trello status` | tarefa ligada, tempo, arquivos e notas |
| `/trello nota <texto>` | registra uma nota no cartão |
| `/trello encerrar [texto]` | encerra a sessão no cartão |
| `/trello relatorio [hoje\|ontem\|DD/MM] [--trello]` | acompanhamento e horas do dia |
| `/trello configurar <token>` | grava o seu token do Trello |
| `/trello ajuda` | o passo a passo |

## Como funciona por dentro

- `hooks/register.tsx` desenha a faixa e chama o motor `motor/canteiro.mjs` (Node) com `--json`; `motor/chave.json` tem só a chave pública do app "Rangel OS Roadmap" no Trello; o token é de cada pessoa.
- Estado de cada sessão em `~/.trello-cli/canteiro/<id da sessão>.json`. Tempo = só enquanto há prompt: a contagem para 20 minutos depois do último prompt e volta no próximo (a faixa mostra PARADO). Com 4 horas sem prompt a sessão encerra sozinha, mesmo com o Claude Code aberto; qualquer sessão viva também varre as abandonadas (Claude Code fechado sem avisar) e as encerra, contando o tempo até o último prompt.
- No cartão: etiqueta 🟢 Em sessão, comentários (🟢 início · 📝 nota · 🔄 atualização · ⏹ encerramento, cada um com a marca da sessão), checklist 📁 Arquivos mexidos e a linha ⏱ Canteiro na descrição (soma o tempo de todas as sessões e pessoas). Etiqueta e foto só saem quando não resta sessão aberta.
- Quadro de Tarefas padrão: "Rangel OS · Tarefas"; outro nome em `~/.trello-cli/canteiro.json` (`{"quadroTarefas": "..."}`).

## Conferir antes de mudar

`claude plugin validate plugins/trello-canteiro` e `claude plugin test plugins/trello-canteiro`.
