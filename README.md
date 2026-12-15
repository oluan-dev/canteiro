# Canteiro

Extensão do VS Code que organiza sessões do **Claude Code** em guias por pasta, cada guia com terminais que você divide lado a lado ou empilhados, como um tmux dentro do editor.

Serve para quem usa o Claude Code em vários projetos ao mesmo tempo e quer ver tudo numa aba só, sem perder as conversas quando a janela do VS Code recarrega.

## Instalar no Mac

Precisa do [VS Code](https://code.visualstudio.com) 1.92 ou mais novo, do Claude Code (`claude` no Terminal) e do Node.js (`node`).

1. Baixe o `canteiro-0.43.0.vsix` na [página de versões](https://github.com/oluan-dev/canteiro/releases/latest).
2. No VS Code, `Cmd+Shift+P` → **Extensions: Install from VSIX…** → escolha o arquivo.
3. Recarregue a janela (`Cmd+Shift+P` → **Developer: Reload Window**).
4. Clique em **Canteiro** na barra de status, ou aperte `Ctrl+Option+C`.

No Mac, o shell é o seu shell de login (zsh) e a janela flutuante já vem pronta, sem Python, para Apple Silicon e Intel. A gaveta lateral só existe no Windows.

**Ditado por voz (opcional):**

```bash
python3 -m venv ~/.canteiro-ditado
~/.canteiro-ditado/bin/pip install faster-whisper sounddevice
```

Na primeira vez, o macOS pede acesso ao microfone para o VS Code.

## Instalar no Linux

Testado no Linux Mint 22 (Xfce, X11). Precisa do VS Code 1.92 ou mais novo, do Claude Code (`claude`) e do Node.js (`node`). Instale o `.vsix` como no Mac, acima.

O shell de cada sessão é o seu shell de login. Imagem copiada se cola com `Ctrl+V`, sem precisar de `xclip`. A gaveta lateral só existe no Windows.

**Janela flutuante:** usa o GTK e o WebKit do sistema. No Ubuntu, Mint e Debian, se faltar algo:

```bash
sudo apt install python3-gi gir1.2-webkit2-4.1
```

**Ditado por voz (opcional):** precisa do `parec` (pacote `pulseaudio-utils`) ou do `arecord` (`alsa-utils`).

```bash
sudo apt install python3-venv
python3 -m venv ~/.canteiro-ditado
~/.canteiro-ditado/bin/pip install faster-whisper
```

Se aparecer que o microfone está estourando, baixe o volume de entrada nas configurações de som.

> O resto deste guia foi escrito para a versão de Windows (0.19) e ainda vale para o uso geral. O que mudou desde então está em [Novidades](#novidades-da-019-até-a-043).

## Novidades da 0.19 até a 0.43

- **Suporte ao Mac.**
- **Ditado**: o microfone embaixo da sessão põe no prompt o que você fala, sem apertar Enter.
- **Imagens** numa janelinha por cima do terminal: clique num caminho de imagem, ou o Claude roda `node "$CANTEIRO_VER" foto.png`.
- **Clipe** na barra da sessão para anexar arquivos.
- **Barra lateral** com Recentes e a última frase do Claude em cada sessão.
- **Colher** e **Paradas**: conversa encerrada, ou sem uso há 7 dias, sai da frente e volta com um clique.
- **Sementes**: o broto ao lado da pasta anota uma tarefa; **Plantar** abre a conversa com ela.
- **Faxina de sexta**: apaga canteiros vazios e junta os repetidos. Nenhuma conversa é apagada.
- **Economia de memória**: sessão parada há 30 minutos dorme e retoma no clique (`canteiro.dormirMinutos`); há um teto de sessões vivas (`canteiro.maxSessoes`).

## Novidades da 0.44 até a 0.51

- **Suporte ao Linux** (0.51): janela flutuante, ditado e colar imagem.
- **Sessão muda de pasta ou de canteiro** sem parar: arraste a linha dela na barra lateral, ou clique com o botão direito e escolha o destino. O botão direito vale também entre janelas do VS Code.
- **Texto marcado no prompt**: Delete apaga, digitar ou colar troca, `Cmd+X` recorta e `Cmd+C` copia.
- **Imagem colada**: clique em `[Image #1]` na conversa para ver, depois de enviada.
- **Mudanças lado a lado**: quando o Claude pede permissão para editar, o antes e o depois abrem no editor. ✓ aceita, ✕ recusa, e dá para corrigir antes de aceitar.
- **O Claude enxerga o editor**: arquivo aberto, trecho selecionado e erros do VS Code, em todas as sessões ao mesmo tempo e sem a extensão oficial. `canteiro.compartilharEditor` desliga o arquivo e o trecho.
- **`Alt+K`** (`Option+K`) no editor põe `@arquivo#L5-10` no prompt da última sessão em que você clicou.

## Por que existe

Rodar várias sessões do Claude Code no terminal integrado do VS Code vira bagunça: cada projeto num terminal solto, nenhum aviso quando uma sessão termina de responder, e um *Reload Window* derruba tudo o que estava rodando. O Canteiro agrupa as sessões por pasta, avisa quando alguma precisa de você e mantém os processos vivos num servidor próprio, fora da extensão, para que recarregar a janela não interrompa nada.

## Sumário

- [Recursos](#recursos)
- [Requisitos](#requisitos)
- [Instalação](#instalação)
- [Uso](#uso)
- [Configurações](#configurações)
- [Como funciona por dentro](#como-funciona-por-dentro)
- [Problemas comuns](#problemas-comuns)
- [Desenvolvimento](#desenvolvimento)
- [Limitações](#limitações)
- [Licença](#licença)

## Recursos

### Canteiros, guias e sessões

São três níveis:

| Nível | O que é | Onde aparece |
|---|---|---|
| **Canteiro** | Um conjunto de guias com nome próprio ("Canteiro", "Canteiro 2"…). | Uma aba do editor do VS Code. |
| **Guia** | Uma pasta do disco. O nome da guia é sempre o nome da pasta. | A barra de guias no topo do canteiro, com o número de sessões ao lado. |
| **Sessão** | Um terminal rodando o Claude Code naquela pasta. | Um painel dentro da guia. |

Você pode ter vários canteiros abertos em abas diferentes, renomear e apagar canteiros pela paleta de comandos, e reordenar guias arrastando-as na barra.

### Painéis divisíveis

- `Ctrl+\` divide a sessão atual **ao lado**; `Ctrl+Shift+\` divide **abaixo**. A sessão nova abre na mesma pasta e herda o modelo e o esforço da original.
- Arraste a divisória para redimensionar (entre 10% e 90%). Duplo clique na divisória volta a 50/50.
- Arraste a barra de título de um painel sobre outro painel da mesma guia: soltar perto de uma **borda** refaz a divisão daquele lado; soltar no **centro** troca os dois de lugar.
- Os botões de **fechar** e **reiniciar** pedem um segundo clique em até 3 segundos, sem caixa de diálogo.

### Nome da sessão

- O nome do painel vem do título que o próprio Claude Code escreve no terminal (o nome da conversa). Títulos genéricos ("Claude Code", "PowerShell") e caminhos de pasta são ignorados.
- Duplo clique no nome (ou o botão de lápis) abre um campo ali mesmo: **Enter** salva, **Esc** desiste, vazio volta ao nome da pasta. Ao salvar um nome novo, o Canteiro envia `/rename <nome>` para a sessão, então o nome vale também no `/resume` e em outras janelas.

### Modelo e esforço por sessão

Cada painel tem um rodapé com uma pílula que mostra o modelo e o nível de esforço. Clicar abre um menu:

- **Modelo**: "Padrão do Claude" ou uma versão específica, agrupada por família (Fable, Opus, Sonnet, Haiku). A lista fica em `lib.js` (`LISTA_MODELOS`).
- **Esforço**: Padrão, Baixo, Médio, Alto, Extra alto, Máximo (`low`, `medium`, `high`, `xhigh`, `max`).

Com a sessão rodando, a escolha é enviada como `/model <id>` ou `/effort <nível>`. A pílula mostra "…" até a status line do Claude confirmar o que está rodando de verdade; enquanto não há confirmação ela fica marcada como incerta. Escolher "Padrão" vale a partir do próximo reinício da sessão.

### Retomar conversas

Quando o Claude Code abre uma conversa, um hook informa ao Canteiro o id dela e o arquivo onde ela mora. Ao restaurar um canteiro salvo, cada painel volta para a mesma conversa com `claude --resume <id>` (se `canteiro.continuar` estiver ligado e o arquivo da conversa existir e não estiver vazio). Dois casos são tratados sozinhos nos primeiros 20 segundos:

- O Claude responde `No conversation found with session ID`: o painel é limpo e a sessão sobe de novo, sem retomar.
- O Claude avisa que a conversa está `running in the background (<id>)`: o Canteiro digita `claude attach <id>` no terminal.

O botão **Reiniciar** começa uma conversa nova; a antiga continua disponível no `/resume`.

### Sessões que sobrevivem ao reload

Os processos não moram na extensão, e sim num **servidor de sessões** que roda à parte. Recarregar ou fechar a janela do VS Code só solta a tela; ao voltar, a extensão se reconecta e redesenha o que já tinha saído no terminal (até 400.000 caracteres por sessão). Sessões só terminam quando você fecha o painel, fecha a guia ou apaga o canteiro. O servidor se encerra sozinho depois de 30 minutos sem nenhuma sessão.

### Estado salvo

A lista de canteiros, guias, a árvore de divisões, os nomes, modelo, esforço e a conversa de cada painel ficam salvos em dois lugares:

1. No armazenamento do workspace do VS Code (`workspaceState`).
2. Num arquivo de backup `layout-<pasta>.json` na pasta de armazenamento global da extensão, um por pasta aberta no VS Code.

Ao abrir, vale o mais recente dos dois que tenha canteiros. Formatos antigos de estado (versões 1 e 2) são migrados automaticamente. Com `canteiro.reabrir` ligado, os canteiros que estavam abertos quando a janela fechou são reabertos sozinhos, sem criar abas repetidas.

### Avisos

Quando uma sessão que você **não** está olhando termina de responder ou fica esperando você (permissão, pergunta):

- uma bolinha aparece no painel e na guia (laranja = esperando você);
- o título da aba do canteiro pisca com `○` (respondeu) ou `●` (esperando você);
- o VS Code mostra uma notificação com o botão **Abrir**, que leva direto à sessão (`canteiro.avisos`);
- toca um bipe curto: um para "respondeu", dois mais agudos para "esperando você" (`canteiro.som`).

Ao voltar o foco para a janela, o que está na tela conta como visto.

### Colar, soltar e atalhos de teclado no terminal

- `Ctrl+C` com texto selecionado copia; sem seleção, vai como interrupção normal.
- `Ctrl+V` cola texto. Se a área de transferência tiver só imagem, o Canteiro envia `Alt+V`, que é como o Claude Code cola imagem no Windows.
- `Shift+Enter` quebra linha no prompt do Claude (envia `ESC` + `Enter`).
- Arrastar arquivos do **Explorer do VS Code** para um painel cola os caminhos no prompt (com aspas quando há espaço).
- Arrastar arquivos do **Explorador do Windows**: o conteúdo é gravado numa pasta temporária (`%TEMP%\canteiro`) e esse caminho é colado. Limite de 25 MB por arquivo.

### Integração com o editor

O Canteiro procura o arquivo de lock que a extensão do Claude Code grava em `~/.claude/ide/` (ou em `CLAUDE_CONFIG_DIR`), escolhe o da janela atual e passa a porta para cada sessão em `CLAUDE_CODE_SSE_PORT`, com `CLAUDE_CODE_AUTO_CONNECT_IDE=true`. É o mesmo mecanismo que o terminal integrado usa para o Claude abrir diffs no editor e ler a seleção.

### Status line e hooks (relator)

Cada sessão do Claude recebe um arquivo de settings extra (`--settings`) que liga o `relator.js`:

- como **status line**, ele grava o modelo e o esforço que estão rodando de verdade;
- como **hooks** `SessionStart`, `Stop` e `Notification`, ele grava qual conversa foi aberta, quando a sessão respondeu e quando ela espera você.

Se você já tinha uma status line configurada em `~/.claude/settings.json` (tipo `command`), ela continua aparecendo: o relator repassa a mesma entrada para ela.

### Janela flutuante de uma sessão (PiP, Windows)

O botão de duas janelas na barra do painel abre **só aquela sessão** numa janela própria, fora do VS Code, feita com Python e pywebview (`pip/pip.pyw`):

- sem moldura, sempre por cima, com vidro acrílico no Windows 11 e tema claro/escuro igual ao do Windows;
- arraste pela barra de cima, redimensione pela alça do canto inferior direito;
- o botão de alfinete liga/desliga "sempre visível"; o `×` fecha;
- a barra mostra RODANDO, ENCERRADA ou SEM LIGAÇÃO.

Enquanto a sessão está flutuando, o painel no VS Code mostra "Esta sessão está na janela flutuante" e o botão **Trazer de volta**. Fechar a janela devolve a sessão ao painel.

### Canteiro inteiro numa janela à parte

O comando **Janela flutuante deste canteiro** (`Ctrl+Alt+Shift+C`) é outra coisa: move a aba do canteiro para uma janela auxiliar do próprio VS Code e, se a sua versão tiver o comando `workbench.action.toggleWindowAlwaysOnTop`, a prende no topo.

### Gaveta lateral (Windows)

`gaveta/gaveta.pyw` transforma a janela do VS Code numa gaveta: encoste o mouse na borda da tela e o VS Code desliza para dentro; tire o mouse e ele volta para fora. Um trilho pequeno de vidro fica sempre na borda, no meio da altura da tela, com três botões:

- **Abrir** (ícone do VS Code): puxa a gaveta agora.
- **Pino**: trava a gaveta aberta.
- **Seta**: recolhe agora (e solta o pino).
- **Shift + clique direito** no trilho: fecha a gaveta e devolve o VS Code para a posição e o tamanho em que estava.

Com `canteiro.gaveta` ligado, a extensão abre a gaveta toda vez que o VS Code sobe. Só roda uma cópia por vez; uma segunda sai calada. Ajustes ficam em `gaveta/config.json` (veja [Configurações da gaveta](#configurações-da-gaveta)).

### Entrada externa por arquivo (automação)

É por aqui que a [Nina](https://github.com/oluan-dev/nina), auxiliar de voz do mesmo autor, trabalha nas suas sessões: você fala, ela digita na sessão certa e acompanha a resposta.

Outro programa pode listar as sessões vivas e digitar nelas gravando um JSON na pasta de estado da extensão (`<armazenamento global>/estado/`):

- `_entrada.json` com `{ "id": "p1", "oque": "listar" }` devolve as sessões vivas;
- `_entrada.json` com `{ "id": "p2", "alvo": "api", "texto": "rode os testes" }` cola o texto na sessão cujo id, conversa, nome ou pasta casa com o alvo, e aperta Enter (a menos que `"enter": false`).

A resposta volta em `_entrada.ack.json`, com `ok`, o erro ou a sessão escolhida. Se o alvo casar com mais de uma sessão, nada é enviado e a resposta lista as candidatas.

## Requisitos

| Item | Versão / detalhe | Para quê |
|---|---|---|
| macOS, Windows ou Linux | macOS 12 ou mais novo para a janela flutuante; Windows 10 ou 11; Linux com GTK 3 e WebKitGTK 4.1 | A gaveta só existe no Windows. Veja [Limitações](#limitações). |
| VS Code | 1.92 ou mais novo | A extensão. O `node-pty` usado vem dentro do próprio VS Code. |
| Claude Code (CLI) | `claude` no `PATH` | O que roda em cada sessão (configurável). |
| Node.js | `node` no `PATH` | O Claude chama `node relator.js` para status line e hooks. Para os testes, Node 21 ou mais novo (o `npm test` usa glob no `node --test`). |
| PowerShell | `powershell.exe` (padrão) ou `pwsh.exe` | O shell de cada sessão. |
| npm | qualquer versão recente | Para instalar as dependências de build e empacotar. |
| Python 3 + `pywebview` | `pythonw` no `PATH` | Opcional: janela flutuante (PiP) e gaveta. |
| `pillow` | | Opcional: só a gaveta (fotografa a tela atrás do trilho para o efeito de vidro). |

## Instalação

A extensão é instalada a partir do código, gerando um `.vsix`.

1. **Baixe o código.**
   ```bash
   git clone https://github.com/oluan-dev/canteiro.git
   cd canteiro
   ```
   Como saber que deu certo: a pasta `canteiro` tem `package.json`, `extension.js` e as pastas `media/`, `gaveta/` e `pip/`.

2. **Instale as dependências de build** (xterm, addon-fit e vsce).
   ```bash
   npm install
   ```
   Como saber que deu certo: existe a pasta `node_modules/@xterm/xterm`.

3. **Copie os arquivos do xterm para `media/`.**
   ```bash
   npm run assets
   ```
   Como saber que deu certo: `media/xterm.js`, `media/xterm.css` e `media/addon-fit.js` existem e têm a data de agora.

4. **Gere o pacote.** No Mac, rode antes `pip/mac/compilar.sh` (precisa das ferramentas de linha de comando do Xcode), que compila a janela flutuante.
   ```bash
   npx @vscode/vsce package
   ```
   Como saber que deu certo: aparece um arquivo `canteiro-<versão>.vsix` na pasta.

5. **Instale no VS Code.**
   ```bash
   code --install-extension canteiro-<versão>.vsix
   ```
   Troque `<versão>` pelo número do arquivo gerado. Depois recarregue a janela (`Ctrl+Shift+P` → *Developer: Reload Window*).
   Como saber que deu certo: a barra de status mostra **Canteiro** e **Pasta** no canto esquerdo; passar o mouse em **Canteiro** mostra a versão.

6. **Confira o Claude Code e o Node.**
   ```powershell
   claude --version
   node --version
   ```
   Como saber que deu certo: os dois comandos imprimem uma versão. Sem `node`, as sessões rodam, mas sem modelo real na pílula e sem avisos.

7. **(Opcional) Instale os extras de Python** para o PiP e a gaveta.
   ```powershell
   pip install pywebview pillow
   python gaveta\teste.py
   ```
   Como saber que deu certo: `teste.py` imprime `ok`. Depois de recarregar o VS Code, o trilho de vidro aparece na borda da tela (se `canteiro.gaveta` estiver ligado).

## Uso

### Fluxo típico

1. Aperte `Ctrl+Alt+C` (ou clique em **Canteiro** na barra de status). Sem nenhum canteiro, um novo é criado.
2. Clique em **Abrir uma pasta** (ou no `+` da barra de guias, ou em **Pasta** na barra de status). Navegue pelas subpastas a partir da primeira pasta aberta no VS Code (ou da sua pasta de usuário, se nenhuma estiver aberta): clicar numa pasta entra nela, **Abrir esta pasta** confirma, **..** sobe um nível e **Procurar no disco…** abre o diálogo do sistema. Também dá para clicar com o botão direito numa pasta do Explorer e escolher **Abrir pasta neste canteiro…**.
3. A guia nasce com uma sessão rodando `claude` na pasta escolhida, por exemplo `C:\projetos\api`.
4. Divida com `Ctrl+\` ou `Ctrl+Shift+\` para ter mais sessões na mesma pasta. Abra outra guia para outro projeto, por exemplo `C:\projetos\site`.
5. Escolha modelo e esforço na pílula do rodapé de cada painel.
6. Vá trabalhar em outra coisa: quando uma sessão terminar ou pedir algo, o aviso aparece. Clique em **Abrir** para ir direto a ela.
7. Recarregue ou feche o VS Code quando quiser. Ao voltar, os canteiros reabrem e as sessões continuam de onde estavam.

### Comandos

Todos ficam na paleta (`Ctrl+Shift+P`) com o prefixo **Canteiro:**.

| Comando | ID | Atalho | Onde mais aparece | O que faz |
|---|---|---|---|---|
| Abrir canteiro | `canteiro.abrir` | `Ctrl+Alt+C` | Botão **Canteiro** na barra de status; ícone na barra de título de outros editores | Sem canteiros, cria um; com um, abre; com vários, pergunta qual. |
| Novo canteiro | `canteiro.novo` | | Barra de título do canteiro | Cria e abre um canteiro vazio com nome livre ("Canteiro 2"…). |
| Novo canteiro ao lado | `canteiro.novoAoLado` | | | Igual, mas abre num grupo de editor ao lado. |
| Janela flutuante deste canteiro | `canteiro.flutuar` | `Ctrl+Alt+Shift+C` | Barra de título do canteiro | Move a aba para uma janela do VS Code à parte e tenta prendê-la no topo. |
| Renomear este canteiro | `canteiro.renomear` | | Barra de título do canteiro | Pede um nome novo para o canteiro ativo (ou pergunta qual). |
| Apagar um canteiro… | `canteiro.apagar` | | | Escolhe um canteiro e pede confirmação. As guias dele somem da lista. |
| Abrir pasta neste canteiro… | `canteiro.novaGuia` | | Botão **Pasta** na barra de status; barra de título do canteiro; menu de contexto de pasta no Explorer | Abre uma guia nova na pasta escolhida. |

### Atalhos e gestos dentro do canteiro

| Atalho / gesto | Efeito |
|---|---|
| `Ctrl+\` | Divide a sessão ativa ao lado. |
| `Ctrl+Shift+\` | Divide a sessão ativa abaixo. |
| Arrastar a divisória | Redimensiona (10% a 90%). |
| Duplo clique na divisória | Volta a 50/50. |
| Arrastar a barra do painel | Move o painel dentro da guia (borda divide, centro troca). |
| Arrastar uma guia | Muda a ordem das guias. |
| Duplo clique no nome do painel | Renomeia a sessão. |
| `Ctrl+C` com seleção | Copia. |
| `Ctrl+V` | Cola texto; imagem vira `Alt+V`. |
| `Shift+Enter` | Quebra linha no prompt do Claude. |
| Botões do painel | Renomear, janela flutuante, dividir ao lado, dividir abaixo, reiniciar, fechar. |
| `×` na guia | Fecha a guia e todas as sessões dela (pede segundo clique). |

## Configurações

Abra com `Ctrl+,` e busque por **Canteiro**.

| Configuração | Padrão | Escopo | O que faz |
|---|---|---|---|
| `canteiro.comando` | `"claude"` | máquina | O que roda em cada sessão nova. Vazio abre só o terminal. |
| `canteiro.continuar` | `true` | | Ao restaurar uma sessão salva, volta para a conversa que estava naquele painel em vez de começar do zero. |
| `canteiro.reabrir` | `true` | | Reabre sozinho os canteiros que estavam abertos quando a janela foi fechada. |
| `canteiro.avisos` | `true` | | Mostra a notificação do VS Code quando uma sessão que você não está olhando termina de responder ou espera você. |
| `canteiro.som` | `true` | | Toca um bipe curto junto do aviso. |
| `canteiro.shell` | vazio: PowerShell no Windows, o shell de login no Mac e no Linux | máquina | Shell de cada sessão. |
| `canteiro.gaveta` | `true` | | Abre a gaveta lateral do VS Code junto com a janela. Precisa de Python com pywebview e pillow. |

### Por que `comando` e `shell` só valem na configuração do usuário

`canteiro.comando` e `canteiro.shell` têm `"scope": "machine"`. Com esse escopo, o VS Code só aceita esses valores nas configurações do usuário (ou da máquina remota), nunca no `.vscode/settings.json` de uma pasta. O motivo é segurança: os dois viram linha de comando executada. Se uma pasta pudesse defini-los, bastaria abrir um repositório de terceiros e criar uma sessão para rodar o que quem escreveu aquele repositório quisesse.

Pelo mesmo motivo, o resto da linha de comando é montado só com valores conhecidos: o modelo precisa estar na lista de `lib.js`, o esforço precisa ser um dos cinco níveis, o id de conversa precisa ser um UUID, e um caminho de settings com aspas simples é descartado.

### Configurações da gaveta

A gaveta lê `gaveta/config.json` (dentro da pasta da extensão instalada). Qualquer campo ausente usa o padrão.

| Campo | Padrão | O que faz |
|---|---|---|
| `lado` | `"esquerda"` | Borda da tela onde fica o trilho: `"esquerda"` ou `"direita"`. |
| `largura` | `0.55` | Largura da gaveta como fração da largura da tela (mínimo de 360 px). |
| `espera_abrir` | `0.25` | Segundos com o mouse encostado na borda até abrir. |
| `espera_fechar` | `0.6` | Segundos com o mouse fora da gaveta até recolher. |
| `titulo` | `"Visual Studio Code"` | Fim do título da janela que vai para a gaveta. A primeira janela visível cujo título termina assim é a escolhida. |

Para abrir a gaveta sem o VS Code: `gaveta\gaveta.cmd` (ou `pythonw gaveta.pyw`). Para abrir no login do Windows, ponha um atalho de `gaveta.cmd` em `shell:startup` (`Win+R`).

## Como funciona por dentro

```mermaid
flowchart LR
    subgraph VSCode["VS Code"]
        W["Webview do canteiro<br/>media/canteiro.js + arvore.js + xterm"]
        E["Extensão<br/>extension.js + lib.js"]
        C["cliente.js"]
        P["pip.js<br/>ponte http do PiP"]
    end
    S["servidor.js<br/>servidor de sessões<br/>(processo solto, node-pty)"]
    CL["claude<br/>dentro do PowerShell"]
    R["relator.js<br/>status line + hooks"]
    D[("pasta estado/<br/>*.status.json<br/>*.evento.json")]
    PY["pip/pip.pyw<br/>janela flutuante"]
    G["gaveta/gaveta.pyw<br/>gaveta lateral"]

    W <-- "postMessage" --> E
    E --> C
    C <-- "HTTP + SSE em 127.0.0.1 com chave" --> S
    S -- "spawn (ConPTY)" --> CL
    CL -- "--settings" --> R
    R -- "grava" --> D
    D -- "fs.watch" --> E
    E --> P
    P <-- "HTTP + SSE em 127.0.0.1 com chave" --> PY
    E -. "inicia" .-> G
```

### Módulos

| Arquivo | Papel |
|---|---|
| `extension.js` | O host da extensão. Registra comandos, botões da barra de status e o serializador das abas; cria cada canteiro como um webview; monta a linha de comando de cada sessão e o ambiente (porta da IDE, variáveis `CANTEIRO_*`); salva o estado nos dois lugares; vigia a pasta de estado e transforma os arquivos do relator em mensagens para a aba certa; mostra avisos e faz a aba piscar; atende a entrada externa por arquivo; abre a gaveta. |
| `lib.js` | Funções puras, sem dependência do VS Code, testadas em Node: lista de modelos, montagem segura da linha de comando, settings do relator, escolha da porta da IDE, caminhos para colar, nome de arquivo seguro, migração de estado entre versões, escolha entre estado e backup, detecção das recusas do Claude, quais canteiros reabrir, busca de sessão por alvo. |
| `servidor.js` | O dono real dos processos. Sobe pelo executável do VS Code em modo Node (`ELECTRON_RUN_AS_NODE=1`), que é o jeito de carregar o `node-pty` que já vem dentro do VS Code. Escuta só em `127.0.0.1`, numa porta sorteada, e exige uma chave aleatória em toda requisição. Rotas: `saude`, `abrir`, `fluxo` (SSE com o que já saiu e depois o ao vivo), `entrada`, `tamanho`, `matar`. Guarda até 400.000 caracteres de saída por sessão e sai sozinho após 30 minutos sem sessões. |
| `cliente.js` | A ponta da extensão para o servidor. Lê o arquivo de trava `servidor.json` (porta, chave, pid), reaproveita um servidor que já esteja vivo ou sobe um novo, e entrega para o resto da extensão um objeto com a mesma cara de um processo do `node-pty` (`onData`, `onExit`, `write`, `resize`, `kill`). |
| `relator.js` | Chamado pelo próprio Claude. `node relator.js status` grava modelo e esforço reais em `<sessão>.status.json` e repassa a entrada para a status line original. `node relator.js evento <tipo>` grava `<sessão>.evento.json` com o tipo (`inicio`, `respondeu`, `atencao`), a mensagem, o id da conversa e o caminho do transcrito. Grava por arquivo temporário e renomeia, e recusa id de sessão fora de `[a-z0-9]`. |
| `pip.js` | Ponte HTTP do PiP, também só em `127.0.0.1` com chave sorteada. Serve a página `media/pip.html` e os arquivos do xterm, derrama a saída da sessão por SSE e devolve o que você digita. Abre `pip/pip.pyw` com `pythonw` e registra erros em `%TEMP%\canteiro-pip.log`. |
| `media/canteiro.js` | A interface dentro do webview: guias, painéis, divisórias, arrastar e soltar, rodapé de modelo e esforço, renomear, avisos e bipe, colar imagem e soltar arquivo, tema do terminal seguindo o tema do VS Code. |
| `media/arvore.js` | A árvore de painéis de uma guia: cada nó é uma sessão ou uma divisão com dois filhos. Dividir, fechar, mover, reordenar guias, validar estado salvo e extrair o nome da conversa do título do terminal. Roda no webview e no Node (testes). |
| `media/pip.html` | A página da janela flutuante: xterm, barra arrastável, alça de redimensionar, botões de topo e fechar. |
| `pip/pip.pyw` | A janela do PiP em pywebview: sem moldura, sempre no topo, acrílico do Windows 11, arraste e redimensionamento entregues ao próprio Windows. |
| `gaveta/gaveta.pyw` + `trilho.html` | A gaveta: vigia o mouse a cada 50 ms, anima a janela do VS Code com `SetWindowPos` e desenha o trilho de vidro a partir de uma foto da tela atrás dele (o trilho fica fora da própria foto). |

### Onde ficam os arquivos

Tudo vai para a pasta de armazenamento global da extensão (no Windows, normalmente `%APPDATA%\Code\User\globalStorage\oluan-dev.canteiro\`):

| Arquivo | Conteúdo |
|---|---|
| `servidor.json` | Porta, chave e pid do servidor de sessões. |
| `servidor.log` | Log do servidor de sessões. |
| `sessao-settings.json` | Settings extras passados a cada `claude` (status line e hooks do relator). |
| `layout-<pasta>.json` | Backup do estado dos canteiros, um por pasta aberta no VS Code. |
| `estado/` | Arquivos `.status.json` e `.evento.json` de cada sessão, e `_entrada.json` / `_entrada.ack.json` da entrada externa. |

Arquivos soltos do Explorador do Windows vão para `%TEMP%\canteiro\`.

## Problemas comuns

| Sintoma | Causa | Solução |
|---|---|---|
| `Canteiro: o servidor de sessoes nao subiu; veja ...\servidor.log` | O servidor não respondeu depois de 50 tentativas (cerca de 5 segundos ou mais). A causa mais provável é o `node-pty` não ter sido achado dentro da instalação do VS Code (`node_modules.asar` ou `node_modules`). | Leia o `servidor.log` indicado na mensagem. Atualize o VS Code e recarregue a janela. |
| O painel mostra `Pasta nao existe: <caminho>` | A pasta da guia foi apagada ou renomeada depois que o canteiro foi salvo. | Feche a guia e abra de novo na pasta certa. |
| O painel mostra `Nao abriu a sessao: <erro>` | O servidor de sessões recusou ou não respondeu ao pedido. | Recarregue a janela; se repetir, veja o `servidor.log`. |
| O terminal abre, mas `claude` não é reconhecido | O Claude Code não está no `PATH` do shell. | Instale o Claude Code ou ponha o caminho completo em `canteiro.comando` (configuração do usuário). |
| A pílula fica sempre "Ainda não confirmado" e nenhum aviso chega | A status line e os hooks não rodam: falta `node` no `PATH`, ou apareceu `Canteiro: avisos e modelo real desligados` ao abrir. | Instale o Node.js, confira `node --version` e recarregue a janela. |
| Painel restaurado começa conversa nova | `canteiro.continuar` está desligado, o arquivo da conversa sumiu, ou o Claude recusou retomar (nesse caso o Canteiro sobe uma sessão limpa de propósito). | Ligue `canteiro.continuar`. A conversa antiga, se existir, continua no `/resume`. |
| `Canteiro: a janela flutuante nao abriu (...). Precisa de Python com pywebview.` | Falta `pythonw` no `PATH` ou o pacote `pywebview`, ou a janela saiu com erro. | `pip install pywebview` e confira o motivo em `%TEMP%\canteiro-pip.log`. |
| `Canteiro: esta sessao ainda nao subiu.` | Você pediu a janela flutuante de um painel cujo processo ainda não existe. | Espere a sessão aparecer no terminal e tente de novo. |
| `Canteiro: esta versao do VS Code nao prende a janela no topo.` | A versão do VS Code não tem `workbench.action.toggleWindowAlwaysOnTop`. | A janela à parte funciona mesmo assim, só não fica no topo. Atualize o VS Code se quiser o topo. |
| Arquivo arrastado não foi anexado, com aviso de 25 MB | Arquivos do Explorador do Windows acima de 25 MB são recusados. | Arraste pelo Explorer do VS Code (só o caminho é colado, sem limite de tamanho) ou cole o caminho à mão. |
| A gaveta não puxa o VS Code | Nenhuma janela visível tem título terminando em `titulo`, ou o VS Code está em outro idioma/título. | Ajuste `titulo` em `gaveta/config.json`. |
| Trilho da gaveta não aparece | `canteiro.gaveta` desligado, falta `pythonw`, `pywebview` ou `pillow`. | Rode `python gaveta\teste.py` e `pythonw gaveta\gaveta.pyw` na mão para ver o erro. |
| Processos do Claude continuam rodando depois de fechar o VS Code | Comportamento esperado: as sessões moram no servidor de sessões. | Feche os painéis ou guias para encerrar. Sem sessões, o servidor sai sozinho em 30 minutos. |

## Desenvolvimento

### Testes

```bash
npm test
```

Roda `node --test "test/**/*.test.js"` (107 testes, sem VS Code nem Claude). Cobrem:

- `test/arvore.test.js`: dividir, fechar, mover, reordenar, validar estado, nome a partir do título;
- `test/lib.test.js`: linha de comando, settings do relator, migração de estado, backup, porta da IDE, recusas do Claude, busca por alvo, caminhos para colar;
- `test/servidor.test.js`: servidor de sessões com um `node-pty` falso (chave, anexar, reload, matar);
- `test/pip.test.js`: ponte do PiP (só `127.0.0.1`, chave, arquivos servidos, entrada e saída);
- `test/relator.test.js`: status, eventos, repasse para a status line original, id inválido.

A gaveta tem a própria checagem em Python:

```powershell
python gaveta\teste.py
```

### Atualizar o xterm

Depois de mudar a versão de `@xterm/xterm` ou `@xterm/addon-fit` no `package.json`:

```bash
npm install
npm run assets
```

O script copia `xterm.js`, `xterm.css` e `addon-fit.js` de `node_modules` para `media/`, que é de onde o webview e o PiP carregam.

### Empacotar

```bash
npx @vscode/vsce package
```

O `.vscodeignore` deixa de fora `node_modules/`, `test/` e arquivos `.vsix`; as pastas `gaveta/` e `pip/` vão dentro do pacote.

## Limitações

- **Gaveta só no Windows.** No Windows, a linha de cada sessão é passada com argumentos do PowerShell (`-NoLogo -NoExit -Command <linha>`), então `canteiro.shell` precisa ser `powershell.exe` ou `pwsh.exe`; bash ou cmd não funcionam com esses argumentos. O servidor pede ConPTY. A gaveta e o PiP usam APIs do Win32 por `ctypes` e o backend WinForms do pywebview.
- **Gaveta e PiP usam só o monitor principal**: o tamanho da tela vem de `GetSystemMetrics`, e o PiP abre no canto inferior direito dessa tela.
- **Acrílico do PiP só no Windows 11.** Em versões sem suporte, a janela abre sem o vidro (o motivo vai para o log).
- **A lista de modelos é fixa** em `lib.js`. Modelo novo exige editar a lista; modelo aposentado aparece como erro no próprio terminal.
- **Painéis só se movem dentro da mesma guia.**
- **Terminal próprio, não o integrado.** Os painéis são xterm dentro de um webview; perfis, extensões e configurações do terminal integrado do VS Code não se aplicam. A tela redesenhada depois de um reload guarda no máximo 400.000 caracteres por sessão.
- **Sessões continuam rodando depois que o VS Code fecha**, até você fechá-las ou até 30 minutos sem nenhuma sessão.
- **Entrada externa sem autenticação própria**: quem pode escrever na pasta de estado da extensão pode digitar nas sessões. A proteção é a permissão do seu usuário nessa pasta.
- **Arquivo solto do Explorador do Windows**: até 25 MB, e fica gravado em `%TEMP%\canteiro\`.

## Licença

[MIT](LICENSE) © 2026 oluan-dev

## Trello dentro do Claude Code (complemento `trello-canteiro`)

Faixa acima do prompt de cada sessão do Claude Code para escolher **Quadro › Lista › Cartão** do Trello. A partir do **Ligar**, a sessão registra no cartão o tempo trabalhado, os arquivos mexidos, notas de progresso e a foto de quem está trabalhando; cartão de outro quadro ganha um gêmeo no quadro de Tarefas; `/trello relatorio` monta o acompanhamento e as horas do dia, por tarefa e por pessoa.

Instalar, em qualquer pasta, dentro do Claude Code:

```
/plugin install trello-canteiro --marketplace oluan-dev/canteiro
```

Reabra o Claude Code: na primeira vez a faixa mostra o passo a passo completo (token do Trello, escolher tarefa, nota, encerrar, relatório); `/trello ajuda` repete. Detalhes em [plugins/trello-canteiro/README.md](plugins/trello-canteiro/README.md).

## Linha de status do Claude Code (`claude/statusline.py`)

Mostra, embaixo do prompt, o uso de 5 h, o da semana e **quanto a sessão atual pesa no % semanal** (quatro casas, nunca abaixo de 0,0001%), calculado pelas transcrições da máquina. Para usar:

```
cp claude/statusline.py claude/statusline.sh ~/.claude/
chmod +x ~/.claude/statusline.sh
```

e em `~/.claude/settings.json`: `"statusLine": { "type": "command", "command": "~/.claude/statusline.sh" }`.

