/* global acquireVsCodeApi, Terminal, FitAddon, Arvore */
(function () {
  const vscode = acquireVsCodeApi();
  const elGuias = document.getElementById('guias');
  const elPalco = document.getElementById('palco');

  let versaoEstado = 0;     // numero do ultimo estado que o host mandou
  let canteiroId = null;    // qual canteiro esta aba desenha
  let guias = [];           // [{ id, nome, pasta, raiz }]
  let guiaAtiva = null;     // id da guia visivel
  let sessaoAtiva = null;   // id da sessao com foco
  let estilo = 'guias';     // guias | lateral | empilhado
  // So na aba unica (estilos de lista): os canteiros, cada um um grupo.
  // [{ id, nome, aberto }]; cada guia diz o seu em g.canteiro.
  let grupos = null;
  const terms = new Map();  // sessaoId -> { term, fit, host, aberto, vivo, cols, rows, ... }
  const palcos = new Map(); // guiaId -> div que guarda o layout daquela guia
  // O que a status line do claude diz que esta rodando: sessaoId -> { modelo, nomeModelo, esforco }
  const reais = new Map();
  // Respostas que chegaram sem voce olhar: sessaoId -> 'respondeu' | 'atencao'
  const naoVistas = new Map();
  // Sessoes que vieram do estado salvo e ainda nao subiram: retomam a conversa
  // daquela pasta em vez de comecar do zero. Vale uma vez cada.
  const restauradas = new Set();
  let somLigado = true;
  // Onde parou cada sessao (o host le o fim da conversa): id -> { pedido, fala, pergunta }
  const resumos = new Map();
  let caderno = [];          // conversas colhidas, a mais nova no fim
  let sementes = {};         // pasta -> [{ id, texto, quando }]
  let paradaDias = 7;
  let contexto = { pronto: false, pastas: {} };   // arquivos que mudam a IA, por pasta aberta
  const contextoAberto = new Set();               // guias com a lista aberta
  let paradasAberta = false; // a secao Paradas no pe da lateral
  let campoSemente = null;   // { guia, texto } enquanto voce anota uma semente

  // ---------- largura da barra lateral ----------

  const LARGURA_LATERAL = 250;
  let larguraLateral = LARGURA_LATERAL;
  function aplicarLargura(px) {
    larguraLateral = Math.round(Math.max(140, Math.min(px, window.innerWidth * 0.7)));
    document.body.style.setProperty('--largura-lateral', larguraLateral + 'px');
  }
  const alca = document.createElement('div');
  alca.className = 'alca-lateral';
  alca.title = 'Arraste para mudar a largura. Duplo clique volta ao normal.';
  elPalco.before(alca);
  const guardarLargura = () => vscode.postMessage({ t: 'larguraLateral', largura: larguraLateral });
  alca.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    alca.setPointerCapture(ev.pointerId);   // segue o mouse mesmo fora do painel
    const folga = ev.clientX - elGuias.getBoundingClientRect().right;
    let mexeu = false;
    const mover = e => { mexeu = true; aplicarLargura(e.clientX - folga - elGuias.getBoundingClientRect().left); };
    const soltar = () => {
      alca.removeEventListener('pointermove', mover);
      alca.removeEventListener('lostpointercapture', soltar);
      alca.classList.remove('arrastando');
      document.body.classList.remove('arrastando-x');
      if (mexeu) guardarLargura();
    };
    alca.classList.add('arrastando');
    document.body.classList.add('arrastando-x');
    alca.addEventListener('pointermove', mover);
    alca.addEventListener('lostpointercapture', soltar);
  });
  alca.addEventListener('dblclick', () => { aplicarLargura(LARGURA_LATERAL); guardarLargura(); });

  // ---------- utilidades ----------

  function salvar() {
    vscode.postMessage({ t: 'salvar', guias, guiaAtiva, v: versaoEstado });
  }

  // Webview nao abre janela; quem abre e o VS Code.
  function abrirLink(url) {
    vscode.postMessage({ t: 'abrirLink', url });
  }

  function abrirCaminho(sessao, caminho, perto = []) {
    vscode.postMessage({ t: 'abrirCaminho', caminho, base: sessao.pasta, perto, id: sessao.id });
  }

  // ---------- janelinha de imagem ----------
  // O terminal so desenha texto. Imagem que o claude manda mostrar (ver.js)
  // ou caminho de imagem clicado chega aqui e aparece por cima de tudo.
  // Fecha no X, no Esc ou clicando fora; clicar na imagem abre no Windows.
  function janelaImagens(imagens) {
    document.getElementById('janela-imagem')?.remove();
    const fundo = document.createElement('div');
    fundo.id = 'janela-imagem';
    const caixa = document.createElement('div');
    caixa.className = 'caixa';
    const fechar = () => { fundo.remove(); document.removeEventListener('keydown', tecla, true); };
    // Captura: o Esc fecha a janelinha e nao chega no claude.
    function tecla(e) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      fechar();
    }
    const x = document.createElement('button');
    x.className = 'fechar';
    x.title = 'Fechar (Esc)';
    x.textContent = '×';
    x.onclick = fechar;
    caixa.appendChild(x);
    for (const im of imagens) {
      const fig = document.createElement('figure');
      const img = document.createElement('img');
      img.src = im.dado;
      img.alt = im.caminho;
      img.title = NO_LINUX ? 'Abrir no visualizador de imagens' : NO_MAC ? 'Abrir no visualizador do Mac' : 'Abrir no visualizador do Windows';
      img.onclick = () => vscode.postMessage({ t: 'abrirCaminho', caminho: im.caminho, base: '', perto: [] });
      const nome = document.createElement('figcaption');
      nome.textContent = im.caminho.split(/[\\/]/).pop();
      nome.title = im.caminho;
      fig.append(img, nome);
      caixa.appendChild(fig);
    }
    fundo.onclick = e => { if (e.target === fundo) fechar(); };
    fundo.appendChild(caixa);
    document.body.appendChild(fundo);
    document.addEventListener('keydown', tecla, true);
  }

  // URL e caminho escritos na tela viram link clicavel. Le o paragrafo em
  // volta da linha, porque link quebrado em duas linhas tambem conta.
  function linksSoltos(term, sessao) {
    // Uma linha da tela celula a celula: emoji ocupa duas colunas e
    // desalinharia o indice de coluna.
    const celula = term.buffer.active.getNullCell();
    let cache = new Map();
    function ler(n) {
      if (cache.has(n)) return cache.get(n);
      const linha = term.buffer.active.getLine(n);
      let r = null;
      if (linha) {
        let texto = '';
        const xs = [];
        for (let x = 0; x < linha.length; x++) {
          const cel = linha.getCell(x, celula);
          if (!cel || cel.getWidth() === 0) continue;
          const ch = cel.getChars() || ' ';
          for (let i = 0; i < ch.length; i++) xs.push(x);
          texto += ch;
        }
        r = { texto, xs, y: n + 1, envolta: linha.isWrapped };
      }
      cache.set(n, r);
      return r;
    }
    const vazia = l => !l || !l.texto.trim();
    // Pastas com caminho inteiro escritas acima da linha n, a mais perto
    // primeiro. O Claude escreve "Arquivos em C:\...\final\:" e embaixo so os
    // nomes; e nelas que o host procura o nome solto.
    function pastasAcima(n) {
      cache = new Map();
      const linhas = [];
      for (let i = Math.max(0, n - 40); i <= n; i++) { const l = ler(i); if (l) linhas.push(l); }
      const { texto } = juntarLinhas(linhas, term.cols);
      const pastas = [];
      for (const m of texto.matchAll(RE_CAMINHO)) {
        let cam = m[0].replace(/[.,;:]+$/, '');
        if (!ABSOLUTO.test(cam)) continue;
        if (EXTENSOES.test(cam)) cam = cam.replace(/[^\\/]+$/, '');   // arquivo: fica a pasta dele
        if (cam && !pastas.includes(cam)) pastas.push(cam);
      }
      return pastas.reverse().slice(0, 5);
    }
    return {
      provideLinks(y, devolver) {
        cache = new Map();   // o buffer muda entre um hover e outro
        const n = y - 1;
        if (vazia(ler(n))) return devolver(undefined);
        // ponytail: ate 4 linhas para cada lado; link maior que isso fica cortado.
        let de = n, ate = n;
        while (de > n - 4 && de > 0 && !vazia(ler(de - 1))) de--;
        while (ate < n + 4 && !vazia(ler(ate + 1))) ate++;
        const bloco = [];
        for (let i = de; i <= ate; i++) bloco.push(ler(i));
        const { texto, pos } = juntarLinhas(bloco, term.cols);
        const faixa = (i, tam) => ({ start: pos[i], end: pos[i + tam - 1] });
        const toca = r => r.start.y <= y && r.end.y >= y;

        const links = [];
        const usados = [];
        for (const m of texto.matchAll(/https?:\/\/[^\s"'<>()\[\]]+/g)) {
          const url = m[0].replace(/[.,;:!?]+$/, '');
          usados.push([m.index, m.index + url.length]);
          const range = faixa(m.index, url.length);
          if (toca(range)) links.push({ text: url, range, activate: () => abrirLink(url) });
        }
        // Imagem colada: o claude so escreve o numero dela.
        for (const m of texto.matchAll(/\[Image #(\d+)\]/g)) {
          const range = faixa(m.index, m[0].length);
          if (toca(range)) links.push({ text: m[0], range, activate: () => vscode.postMessage({ t: 'abrirColada', id: sessao.id, n: Number(m[1]) }) });
        }
        // Caminho de arquivo ou pasta escrito na tela. Precisa de barra (ou
        // letra de unidade) e de extensao, senao palavra comum viraria link.
        // ponytail: o host so abre o que existe; o que nao existe fica
        // sublinhado e o clique nao faz nada.
        for (const m of texto.matchAll(RE_CAMINHO)) {
          if (usados.some(([a, b]) => m.index >= a && m.index < b)) continue;
          const cam = m[0].replace(/[.,;:]+$/, '');
          if (!pareceCaminho(cam)) continue;
          const range = faixa(m.index, cam.length);
          if (toca(range)) links.push({ text: cam, range, activate: () => abrirCaminho(sessao, cam, pastasAcima(n)) });
        }
        term.ultimosLinks = { linha: y, links: links.map(l => l.text) };   // vai no registro do clique
        devolver(links.length ? links : undefined);
      },
    };
  }

  // No Mac, imagem no claude e Ctrl+V (no Windows, Alt+V) e copiar e Cmd+C.
  const NO_MAC = /Mac/i.test(navigator.platform);
  const NO_LINUX = /Linux/i.test(navigator.platform);

  // Aspas, parenteses e vírgula param o caminho; :12:3 no fim e linha:coluna.
  const EXT = 'md|markdown|txt|log|json|jsonl|yml|yaml|toml|ini|cfg|env|csv|tsv|js|cjs|mjs|jsx|ts|tsx|py|pyw|sh|bash|ps1|psm1|bat|cmd|go|rs|java|kt|rb|php|c|h|cpp|hpp|cs|sql|html|htm|css|scss|vue|svelte|png|jpg|jpeg|gif|svg|webp|bmp|ico|tif|tiff|heic|psd|pdf|zip|7z|rar|gz|tar|vsix|base|canvas|doc|docx|xls|xlsx|xlsm|ppt|pptx|odt|ods|odp|rtf|mp4|mov|mkv|avi|webm|mp3|wav|ogg|m4a|xml|jsonc|ipynb|lua|dart|swift|exe|msi|apk|db|sqlite';
  const EXTENSOES = new RegExp('\\.(?:' + EXT + ')(?::\\d+(?::\\d+)?)?$', 'i');
  // Absoluto (C:\ ou ~\) aceita espaco e acento nas pastas ("Marketing
  // Empresa") e no nome do arquivo ("Manual Planos 2026.pdf"), mas o nome
  // com espaco precisa fechar numa extensao conhecida, e o menor que fecha
  // ganha: "a.md e b.md" continua dois links.
  const NOME = '[\\p{L}\\p{N}_.\\-]';
  const LINHA = '(?::\\d+(?::\\d+)?)?';
  // No Mac o absoluto comeca em /Users, /Volumes... So essas raizes: um
  // "/resume" ou "/model" escrito na tela nao e caminho.
  const RAIZ_MAC = '/(?:Users|Volumes|Applications|Library|private|tmp|var|opt|etc|home)/';
  const ABSOLUTO = new RegExp('^(?:[a-zA-Z]:[\\\\/]|~[\\\\/]|' + RAIZ_MAC + ')');
  const RE_CAMINHO = new RegExp(
    '(?:[a-zA-Z]:[\\\\/]|~[\\\\/]|(?<![\\p{L}\\p{N}_.\\-/\\\\])' + RAIZ_MAC + ')(?:' + NOME + '+(?: ' + NOME + '+)*[\\\\/])*' +
    '(?:(?:' + NOME + '+ )+?' + NOME + '*\\.(?:' + EXT + ')(?![\\p{L}\\p{N}_\\-]|\\.[\\p{L}\\p{N}])|' + NOME + '*)' + LINHA +
    '|(?:\\.{1,2}[\\\\/])?' + NOME + '+(?:[\\\\/]' + NOME + '+)*[\\\\/]?' + LINHA, 'giu');

  function pareceCaminho(cam) {
    const temSep = /[\\/]/.test(cam) || /^[a-zA-Z]:/.test(cam);
    const temExt = EXTENSOES.test(cam);
    if (!temSep && !temExt) return false;
    return temExt || /[\\/]$/.test(cam);
  }

  // Junta as linhas de um paragrafo num texto so, lembrando a posicao na tela
  // de cada caractere. Linha que bateu na borda (ou que o terminal quebrou)
  // continua colada; a que parou antes foi quebrada num espaco, que volta.
  // O recuo da linha seguinte e do claude, nao do texto: sai.
  // ponytail: palavra que termina exatamente na borda cola na seguinte; raro.
  function juntarLinhas(linhas, cols) {
    let texto = '';
    const pos = [];
    linhas.forEach((l, k) => {
      let ini = 0;
      if (k > 0) {
        const antes = linhas[k - 1];
        const semFim = antes.texto.replace(/ +$/, '');
        const fim = semFim.length;
        // O Claude quebra URL comprida alguns caracteres antes da borda, nao
        // nela. Linha que termina no meio de uma URL, perto da borda, cola.
        const urlNaBorda = fim >= cols - 15 && /https?:\/\/[^\s"'<>()[\]]+$/.test(semFim);
        const colada = l.envolta || fim >= cols - 2 || urlNaBorda;
        if (!l.envolta) ini = l.texto.length - l.texto.replace(/^ +/, '').length;
        if (colada) {
          texto = texto.replace(/ +$/, '');
          pos.length = texto.length;
        } else {
          texto = texto.replace(/ +$/, '') + ' ';
          pos.length = texto.length - 1;
          pos.push(pos[pos.length - 1]);
        }
      }
      for (let i = ini; i < l.texto.length; i++) {
        texto += l.texto[i];
        pos.push({ x: l.xs[i] + 1, y: l.y });
      }
    });
    return { texto, pos };
  }

  function nomeDe(pasta) {
    const partes = pasta.replace(/[\\/]+$/, '').split(/[\\/]/);
    return partes[partes.length - 1] || pasta;
  }

  function guiaDe(id) {
    return guias.find(g => g.id === id) || null;
  }

  // Guias com terminais na tela: a ativa, ou todas as abertas no empilhado.
  function visiveis() {
    if (estilo === 'empilhado') return guias.filter(g => g.aberta !== false && grupoAberto(g));
    const g = guiaDe(guiaAtiva);
    return g ? [g] : [];
  }

  function grupoDe(g) {
    return grupos && (grupos.find(x => x.id === g.canteiro) || grupos[0]) || null;
  }

  function grupoAberto(g) {
    const gr = grupoDe(g);
    return !gr || gr.aberto !== false;
  }

  function guiasDoGrupo(gr) {
    return guias.filter(g => grupoDe(g) === gr);
  }

  function guiaDaSessao(sessaoId) {
    return guias.find(g => Arvore.achar(g.raiz, sessaoId)) || null;
  }

  function cor(nome, reserva) {
    const v = getComputedStyle(document.body).getPropertyValue(nome).trim();
    return v || reserva;
  }

  function temaTerminal() {
    return {
      background: cor('--vscode-terminal-background', cor('--vscode-editor-background', '#1e1e1e')),
      foreground: cor('--vscode-terminal-foreground', cor('--vscode-editor-foreground', '#cccccc')),
      cursor: cor('--vscode-terminalCursor-foreground', cor('--vscode-editorCursor-foreground', '#cccccc')),
      selectionBackground: cor('--vscode-terminal-selectionBackground', cor('--vscode-editor-selectionBackground', '#264f78')),
      black: cor('--vscode-terminal-ansiBlack', '#000000'),
      red: cor('--vscode-terminal-ansiRed', '#cd3131'),
      green: cor('--vscode-terminal-ansiGreen', '#0dbc79'),
      yellow: cor('--vscode-terminal-ansiYellow', '#e5e510'),
      blue: cor('--vscode-terminal-ansiBlue', '#2472c8'),
      magenta: cor('--vscode-terminal-ansiMagenta', '#bc3fbc'),
      cyan: cor('--vscode-terminal-ansiCyan', '#11a8cd'),
      white: cor('--vscode-terminal-ansiWhite', '#e5e5e5'),
      brightBlack: cor('--vscode-terminal-ansiBrightBlack', '#666666'),
      brightRed: cor('--vscode-terminal-ansiBrightRed', '#f14c4c'),
      brightGreen: cor('--vscode-terminal-ansiBrightGreen', '#23d18b'),
      brightYellow: cor('--vscode-terminal-ansiBrightYellow', '#f5f543'),
      brightBlue: cor('--vscode-terminal-ansiBrightBlue', '#3b8eea'),
      brightMagenta: cor('--vscode-terminal-ansiBrightMagenta', '#d670d6'),
      brightCyan: cor('--vscode-terminal-ansiBrightCyan', '#29b8db'),
      brightWhite: cor('--vscode-terminal-ansiBrightWhite', '#e5e5e5'),
    };
  }

  function fonteTerminal() {
    const familia = cor('--vscode-editor-font-family', 'Consolas, "Courier New", monospace');
    const tamanho = parseInt(cor('--vscode-editor-font-size', '13'), 10) || 13;
    return { familia, tamanho };
  }

  // ---------- terminais ----------

  function criarTerm(sessao) {
    if (terms.has(sessao.id)) return terms.get(sessao.id);

    const host = document.createElement('div');
    host.className = 'term';

    const fonte = fonteTerminal();
    const term = new Terminal({
      fontFamily: fonte.familia,
      fontSize: fonte.tamanho,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      theme: temaTerminal(),
      // O ConPTY so reescreve a celula que acha diferente e pula o resto
      // (ESC[1C). Sem isto o xterm reorganiza as linhas ao redimensionar de
      // um jeito que o ConPTY nao faz, e as celulas puladas mostram lixo.
      windowsPty: BUILD_WINDOWS ? { backend: 'conpty', buildNumber: BUILD_WINDOWS } : {},
      // Link OSC 8 (texto com URL por tras).
      linkHandler: { activate: (_ev, url) => abrirLink(url) },
    });
    term.registerLinkProvider(linksSoltos(term, sessao));
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);

    const reg = { term, fit, host, aberto: false, vivo: true, cols: 0, rows: 0 };
    terms.set(sessao.id, reg);

    // Apagando um trecho do campo: o que chega no meio (acento composto) espera.
    term.onData(dados => (reg.editando ? editar(reg, () => enviarA(sessao, dados)) : enviarA(sessao, dados)));

    // O claude escreve o nome da conversa no titulo do terminal; e ele que
    // manda, porque e o nome que o /resume e as outras janelas enxergam.
    // Titulo que volta a generico depois de ter nome e /clear: conversa nova,
    // nome volta ao da pasta. Antes do primeiro nome (abrindo, /resume) nao mexe.
    let viuNome = false;
    term.onTitleChange(titulo => {
      const nome = Arvore.nomeDeTitulo(titulo);
      if (nome) viuNome = true;
      else if (viuNome && sessao.nome) {
        viuNome = false;
        sessao.nome = '';
        salvar();
        atualizarNome(sessao);
        return;
      }
      if (!nome || sessao.nome === nome) return;
      if (sessao.nomeAntigo === semSinal(nome)) return;   // herdado do /clear
      delete sessao.nomeAntigo;
      sessao.nome = nome;
      salvar();
      atualizarNome(sessao);
    });

    // Tecla barrada no keydown tem que ser barrada no keypress que vem logo
    // atras; senao o xterm manda ela de novo (Shift+Enter virava Enter).
    let barrou = false;
    term.attachCustomKeyEventHandler(ev => {
      if (ev.type === 'keypress') return !barrou;
      if (ev.type !== 'keydown') return true;
      reg.mexeu = Date.now();
      barrou = teclaDoCanteiro(ev) === false;
      return !barrou;
    });

    // O claude 2.1.322 pega o mouse e faz a selecao dele: ao soltar, manda o
    // texto por OSC 52, que o xterm ignorava (o "copied N chars" nao chegava
    // na area de transferencia). So aceita logo depois de tecla ou mouse seu,
    // para saida qualquer nao trocar o que voce copiou.
    term.parser.registerOscHandler(52, dados => {
      const texto = Prompt.textoOsc52(dados);
      if (texto === null || Date.now() - (reg.mexeu || 0) > 2000) return true;
      const s = reg.soltou;
      reg.selClaude = s && Date.now() - s.quando < 2000 && s.noCampo ? { ...s, texto } : null;
      // Marcar no campo e para trocar ou apagar: nao mexe no que voce tinha
      // copiado (o claude mexe por conta dele; o host devolve). Copia no Cmd+C.
      if (reg.selClaude) vscode.postMessage({ t: 'devolverCopia', texto });
      else navigator.clipboard.writeText(texto).catch(() => {});
      return true;
    });

    function teclaDoCanteiro(ev) {
      const atalho = !ev.shiftKey && !ev.altKey && (ev.ctrlKey || (NO_MAC && ev.metaKey)) ? ev.key.toLowerCase() : '';
      const cortar = atalho === 'x';
      // Selecao feita pelo claude dentro do campo (arrastar ou duplo clique).
      // No 2.1.347 ele so sabe apagar, e so se o mouse soltou dentro do campo;
      // digitar ou colar por cima ia para o fim. Quem troca e o Canteiro.
      const doClaude = !term.hasSelection() && !reg.editando ? selecaoDoClaude(reg) : null;
      if (doClaude && atalho === 'c') {
        vscode.postMessage({ t: 'copiarCampo', texto: reg.selClaude.texto || '' });
        return false;
      }
      const textoMarcado = doClaude ? reg.selClaude.texto || '' : '';
      // Colar chega logo depois da tecla, no evento paste: a selecao espera.
      if (!['c', 'v'].includes(atalho) && !['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) reg.selClaude = null;
      // Mexendo no campo pelo mouse: tecla que chega no meio espera a vez.
      if (reg.editando) {
        const d = teclaComoTexto(ev);
        if (d === null) return true;
        editar(reg, () => enviarA(sessao, d));
        return false;
      }
      // Selecao no campo do prompt: apagar, recortar ou digitar por cima.
      const sel = doClaude || selecaoNoCampo(reg);
      if (sel) {
        if (ev.key === 'Dead') {   // acento: apaga agora, a letra vem depois
          editar(reg, () => apagarSelecao(sessao, reg, sel));
          return true;
        }
        const troca = cortar || ev.key === 'Backspace' || ev.key === 'Delete' ? '' : teclaImpressa(ev);
        if (troca !== null) {
          if (cortar) vscode.postMessage({ t: 'copiarCampo', texto: textoMarcado || term.getSelection() });
          editar(reg, async () => {
            await apagarSelecao(sessao, reg, sel);
            if (troca) enviarA(sessao, troca);
          });
          return false;
        }
      }
      // Atalhos do Canteiro nao vao para o processo.
      if (ev.ctrlKey && (ev.key === '\\' || ev.code === 'Backslash')) {
        ev.preventDefault();
        dividir(sessao.id, ev.shiftKey ? 'coluna' : 'linha');
        return false;
      }
      // Ctrl+C com selecao copia; sem selecao vai como interrupcao normal.
      if ((ev.ctrlKey || (NO_MAC && ev.metaKey)) && !ev.shiftKey && ev.key.toLowerCase() === 'c' && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        term.clearSelection();
        return false;
      }
      // Ctrl+V: deixa o navegador disparar o evento de colar no xterm.
      // No Mac quem cola e o Cmd+V; o Ctrl+V e do claude (colar imagem).
      if (!NO_MAC && ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === 'v') return false;
      // Shift+Enter quebra linha: e o ESC+CR que o claude espera (o mesmo
      // que o /terminal-setup configura no terminal do VS Code).
      if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey && !ev.altKey) {
        vscode.postMessage({ t: 'entrada', id: sessao.id, dados: '\x1b\r' });
        return false;
      }
      return true;
    }

    host.addEventListener('mousedown', () => focar(sessao.id));
    ligarCliqueNoCampo(sessao, reg);
    guardarRolagem(reg);
    // Registro de clique (links.log no host): mostra se o clique chegou e que
    // link o xterm tinha debaixo do mouse.
    host.addEventListener('mouseup', () => vscode.postMessage({ t: 'diag', info: { mouse: term.modes.mouseTrackingMode, ...term.ultimosLinks } }));
    ligarColagemESoltura(sessao, reg);
    reg.rodape = criarRodape(sessao, reg);
    return reg;
  }

  // ---------- campo do prompt com o mouse ----------

  function enviarA(sessao, dados) {
    vscode.postMessage({ t: 'entrada', id: sessao.id, dados });
  }

  // Fila por terminal: cada edicao espera a anterior terminar.
  function editar(reg, acao) {
    reg.pendentes = (reg.pendentes || 0) + 1;
    reg.editando = (reg.editando || Promise.resolve()).then(acao).catch(() => {})
      .finally(() => { if (--reg.pendentes === 0) reg.editando = null; });
  }

  // AltGr chega como Ctrl+Alt.
  function teclaImpressa(ev) {
    if (ev.key.length !== 1 || ev.metaKey || ev.ctrlKey !== ev.altKey) return null;
    return ev.key;
  }

  function teclaComoTexto(ev) {
    if (ev.key === 'Backspace') return '\x7f';
    if (ev.key === 'Enter') return ev.shiftKey ? '\x1b\r' : '\r';
    return teclaImpressa(ev);
  }

  function telaDe(term) {
    const b = term.buffer.active, linhas = [];
    for (let y = 0; y < term.rows; y++) {
      const l = b.getLine(b.baseY + y);
      linhas.push(l ? l.translateToString(true) : '');
    }
    return linhas;
  }

  // Campo em volta do cursor, so com a tela no fim (rolada para cima o
  // cursor nem aparece).
  function campo(term) {
    const b = term.buffer.active;
    if (b.viewportY !== b.baseY) return null;
    const linhas = telaDe(term);
    const cx = Prompt.caixa(linhas, b.cursorY);
    return cx && { linhas, cx };
  }

  // Selecao do xterm cortada ao campo; null se nao encosta nele.
  function selecaoNoCampo(reg) {
    const term = reg.term;
    if (!term.hasSelection()) return null;
    const s = term.getSelectionPosition();
    const c = s && campo(term);
    if (!c) return null;
    const base = term.buffer.active.baseY;
    let ini = { x: s.start.x, y: s.start.y - base };
    let fim = { x: s.end.x, y: s.end.y - base };
    if (fim.y < c.cx.topo || ini.y > c.cx.fim) return null;
    if (ini.y < c.cx.topo) ini = { x: 0, y: c.cx.topo };
    if (fim.y > c.cx.fim) fim = { x: term.cols, y: c.cx.fim };
    return { ini, fim };
  }

  // Sem os espacos do fim: o claude pinta alguns ao marcar a linha inteira.
  const textoDoCampo = c => c.linhas.slice(c.cx.topo, c.cx.fim + 1).map(l => l.trimEnd()).join('\n');

  // A selecao que o claude fez no campo; null se o campo mudou depois dela.
  function selecaoDoClaude(reg) {
    const s = reg.selClaude;
    const c = s && campo(reg.term);
    if (!c || textoDoCampo(c) !== s.tela) return null;
    const naTela = p => ({ x: p.x, y: p.y + c.cx.topo });   // o campo pode ter subido ou descido
    return Prompt.trecho(c.linhas, c.cx, naTela(s.a), naTela(s.b), s.texto);
  }

  // O texto colado e o proprio trecho marcado? Com o aviso do claude (OSC 52)
  // ja recebido compara exato; sem ele, com o que esta na tela (a ponta do
  // arraste pode errar uma letra, e fora do campo ele copia o que ha la).
  function ehOMarcado(reg, sel, marcado, texto) {
    const limpo = t => String(t || '').replace(/\s+/g, '');
    const t = limpo(texto);
    if (marcado.texto) return t === limpo(marcado.texto);
    const c = campo(reg.term);
    if (!c) return false;
    let r = '';
    for (let y = sel.ini.y; y <= sel.fim.y; y++) {
      r += c.linhas[y].slice(y === sel.ini.y ? sel.ini.x : 0, y === sel.fim.y ? sel.fim.x : undefined);
    }
    r = limpo(r);
    if (!t || !r) return false;
    if (marcado.b.y > c.cx.fim - c.cx.topo) return t.startsWith(r);
    if (marcado.b.y < 0) return t.endsWith(r);
    return Math.abs(t.length - r.length) <= 2 && (t.includes(r) || r.includes(t));
  }

  // O que estava copiado antes de marcar ('' = nada, ou voce copiou o trecho).
  function copiaDeAntes(id, reg) {
    return new Promise(ok => {
      const teto = setTimeout(() => ok(''), 1000);
      reg.chegouCopia = texto => { clearTimeout(teto); ok(texto || ''); };
      vscode.postMessage({ t: 'copiaDeAntes', id });
    });
  }

  // Espera o claude redesenhar: 40 ms sem saida, ou 400 ms no maximo.
  function esperarTela(term) {
    return new Promise(ok => {
      let quieto = null;
      const ouvinte = term.onWriteParsed(() => { clearTimeout(quieto); quieto = setTimeout(fim, 40); });
      const teto = setTimeout(fim, 400);
      function fim() { clearTimeout(quieto); clearTimeout(teto); ouvinte.dispose(); ok(); }
    });
  }

  // Espera o cursor chegar onde as setas mandaram: chegou(), ou andou e parou
  // (a quebra de palavra enganou a conta). Tempo fixo nao serve: com o claude
  // ocupado a resposta atrasa, e seta repetida apagaria texto demais.
  function esperarCursor(term, chegou) {
    const b = term.buffer.active;
    const x0 = b.cursorX, y0 = b.cursorY;
    return new Promise(ok => {
      let quieto = null;
      const ver = () => {
        clearTimeout(quieto);
        if (chegou()) quieto = setTimeout(fim, 20);
        else if (b.cursorX !== x0 || b.cursorY !== y0) quieto = setTimeout(fim, 200);
      };
      const ouvinte = term.onWriteParsed(ver);
      const teto = setTimeout(fim, 2000);
      function fim() { clearTimeout(quieto); clearTimeout(teto); ouvinte.dispose(); ok(); }
    });
  }

  // Leva o cursor do claude ate a coluna x da linha `linha` do campo (0 = a
  // primeira; o campo pode subir ou descer na tela no meio), conferindo a cada
  // passo. Devolve quantas posicoes andou (negativo = para tras), ou null se
  // nao chegou la.
  async function irPara(sessao, reg, x, linha) {
    const term = reg.term;
    let andou = 0;
    for (let tentativa = 0; tentativa < 8; tentativa++) {
      const c = campo(term);
      // Tela pela metade (o claude redesenhando): olha de novo.
      if (!c) { await new Promise(r => setTimeout(r, 60)); continue; }
      const b = term.buffer.active;
      const ty = Math.min(Math.max(c.cx.topo + linha, c.cx.topo), c.cx.fim);
      const tx = Math.min(Math.max(x, 2), 2 + Math.max(0, c.linhas[ty].trimEnd().length - 2));
      if (b.cursorX === tx && b.cursorY === ty) return andou;
      let n = Prompt.posicao(c.linhas, c.cx, tx, ty) - Prompt.posicao(c.linhas, c.cx, b.cursorX, b.cursorY);
      // Modelo diz que ja chegou mas a celula e outra (palavra quebrada no meio).
      if (n === 0) n = ty > b.cursorY || (ty === b.cursorY && tx > b.cursorX) ? 1 : -1;
      enviarA(sessao, Prompt.setas(n));
      andou += n;
      await esperarCursor(term, () => {
        const d = campo(term);
        return !!d && b.cursorX === tx && b.cursorY === d.cx.topo + ty - c.cx.topo;
      });
    }
    return null;
  }

  async function apagarSelecao(sessao, reg, sel) {
    const c = campo(reg.term);
    reg.term.clearSelection();
    if (!c) return;
    // Sem chegar nas duas pontas nao apaga nada: melhor falhar que comer texto.
    if (await irPara(sessao, reg, sel.ini.x, sel.ini.y - c.cx.topo) === null) return;
    const n = await irPara(sessao, reg, sel.fim.x, sel.fim.y - c.cx.topo);
    if (n > 0) {
      enviarA(sessao, '\x7f'.repeat(n));
      await esperarTela(reg.term);
    }
  }

  // Celula da tela (0, 0 = canto de cima) debaixo do mouse.
  function celulaDoMouse(reg, ev) {
    const tela = reg.host.querySelector('.xterm-screen');
    if (!tela) return { x: 0, y: 0 };
    const r = tela.getBoundingClientRect();
    return {
      x: Math.min(reg.term.cols, Math.max(0, Math.floor((ev.clientX - r.left) / (r.width / reg.term.cols)))),
      y: Math.floor((ev.clientY - r.top) / (r.height / reg.term.rows)),
    };
  }

  // Clique sem arrastar dentro do campo leva o cursor para la. Guarda tambem
  // o arraste que comecou no campo: e a selecao que o claude fez (selClaude).
  function ligarCliqueNoCampo(sessao, reg) {
    let desceu = null;
    let marca = null;   // { a, tela, topo } de quando o botao desceu no campo
    reg.host.addEventListener('mousedown', ev => {
      desceu = ev.button === 0 && !ev.shiftKey && !ev.ctrlKey && !ev.altKey ? ev : null;
      reg.selClaude = null;
      marca = null;
      const c = ev.button === 0 && reg.term.modes.mouseTrackingMode !== 'none' && campo(reg.term);
      const a = c && celulaDoMouse(reg, ev);
      if (!c || a.y < c.cx.topo || a.y > c.cx.fim) return;
      marca = { a: { x: a.x, y: a.y - c.cx.topo }, tela: textoDoCampo(c), topo: c.cx.topo };
      vscode.postMessage({ t: 'guardarCopia' });
    });
    // Na janela: o mouse pode soltar fora do painel. Antes (captura) de o xterm
    // avisar o claude, para a copia dele ja encontrar isto pronto.
    const soltar = ev => {
      if (terms.get(sessao.id) !== reg) return window.removeEventListener('mouseup', soltar, true);
      reg.soltou = { quando: Date.now(), noCampo: false };
      if (!marca) return;
      const b = celulaDoMouse(reg, ev);
      const { a, tela, topo } = marca;
      marca = null;
      reg.mexeu = Date.now();
      reg.soltou = { quando: Date.now(), noCampo: true, a, b: { x: b.x, y: b.y - topo }, tela };
      if (a.x !== b.x || a.y !== b.y - topo) reg.selClaude = { ...reg.soltou, texto: '' };
    };
    window.addEventListener('mouseup', soltar, true);
    reg.host.addEventListener('mouseup', ev => {
      const d = desceu;
      desceu = null;
      reg.mexeu = Date.now();
      const term = reg.term;
      const c = campo(term);
      if (!d || Math.abs(ev.clientX - d.clientX) > 3 || Math.abs(ev.clientY - d.clientY) > 3) return;
      // Claude com mouse ligado ja leva o cursor sozinho.
      if (term.modes.mouseTrackingMode !== 'none') return;
      const tela = reg.host.querySelector('.xterm-screen');
      if (!tela || !c) return;
      const r = tela.getBoundingClientRect();
      const x = Math.round((ev.clientX - r.left) / (r.width / term.cols));
      const y = Math.floor((ev.clientY - r.top) / (r.height / term.rows));
      if (y < c.cx.topo || y > c.cx.fim) return;
      // Duplo clique seleciona palavra; deixa o xterm fazer.
      setTimeout(() => { if (!term.hasSelection()) editar(reg, () => irPara(sessao, reg, x, y - c.cx.topo)); }, 0);
    });
  }

  // Quando o painel some e volta (outra aba do VS Code, outra guia, redesenho),
  // o navegador zera o scrollTop do viewport e dispara um scroll. O xterm
  // obedece, pula para o topo do scrollback e para de acompanhar a saida.
  // Rolagem so vale se veio de voce (rodinha ou barra); a que ninguem pediu e
  // barrada antes de chegar no xterm e o scrollTop volta para onde ele esta.
  function guardarRolagem(reg) {
    const host = reg.host;
    let mexeu = 0;
    let segurando = false;
    host.addEventListener('wheel', () => {
      if (Date.now() - mexeu > 1000) alinharRolagem(reg);   // conserta antes de rolar
      mexeu = Date.now();
    }, { capture: true, passive: true });
    host.addEventListener('mousedown', () => { segurando = true; mexeu = Date.now(); }, true);
    window.addEventListener('mouseup', () => { if (segurando) { segurando = false; mexeu = Date.now(); } });
    host.addEventListener('scroll', ev => {
      if (!ev.target.classList || !ev.target.classList.contains('xterm-viewport')) return;
      if (segurando || Date.now() - mexeu < 1000) return;
      if (!foraDoLugar(reg)) return;   // o proprio xterm acompanhando a saida
      ev.stopImmediatePropagation();
      alinharRolagem(reg);
    }, true);
  }

  // Onde o scrollTop deveria estar para mostrar a linha em que o xterm esta.
  function alvoRolagem(reg) {
    const vp = reg.host.querySelector('.xterm-viewport');
    const buf = reg.term.buffer.active;
    if (!vp || !buf.length || !vp.scrollHeight) return null;
    return { vp, alvo: Math.round(buf.viewportY * vp.scrollHeight / buf.length), linha: vp.scrollHeight / buf.length };
  }

  function foraDoLugar(reg) {
    const a = alvoRolagem(reg);
    return !!a && Math.abs(a.vp.scrollTop - a.alvo) > a.linha;
  }

  function alinharRolagem(reg) {
    if (!reg || !reg.aberto) return;
    const a = alvoRolagem(reg);
    if (a && Math.abs(a.vp.scrollTop - a.alvo) > 1) a.vp.scrollTop = a.alvo;
  }

  // ---------- colar imagem e soltar arquivo ----------

  // No Windows o claude cola imagem com Alt+V (ele mesmo le a area de
  // transferencia). Colagem sem texto = imagem: manda o Alt+V no lugar.
  function ligarColagemESoltura(sessao, reg) {
    reg.host.addEventListener('paste', ev => {
      const itens = ev.clipboardData ? [...ev.clipboardData.items] : [];
      const temTexto = itens.some(i => i.kind === 'string' && i.type === 'text/plain');
      const doClaude = temTexto && !reg.term.hasSelection() ? selecaoDoClaude(reg) : null;
      const sel = doClaude || (temTexto && selecaoNoCampo(reg));
      const marcado = reg.selClaude;
      reg.selClaude = null;
      if (sel) {   // colar por cima da selecao do campo
        const texto = ev.clipboardData.getData('text/plain');
        ev.preventDefault();
        ev.stopPropagation();
        // Ao marcar, o claude copia o trecho por cima do que voce tinha copiado.
        // Colou antes de o host devolver: pede a copia de antes.
        const trocada = doClaude && ehOMarcado(reg, doClaude, marcado, texto);
        editar(reg, async () => {
          const antiga = trocada ? await copiaDeAntes(sessao.id, reg) : '';
          await apagarSelecao(sessao, reg, sel);
          reg.term.paste(antiga || texto);
        });
        return;
      }
      if (temTexto) return; // texto segue o caminho normal do xterm
      ev.preventDefault();
      ev.stopPropagation();
      // No Linux o claude so le imagem copiada com xclip ou wl-paste instalado:
      // vai o arquivo, pelo mesmo caminho de quem solta um no painel.
      const fotos = NO_LINUX ? itens.filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean) : [];
      if (fotos.length) return void mandarArquivos(sessao, reg, fotos);
      vscode.postMessage({ t: 'entrada', id: sessao.id, dados: NO_MAC || NO_LINUX ? '\x16' : '\x1bv' });
    }, true);

    const host = reg.host;
    host.addEventListener('dragover', ev => {
      if (arrastoNosso(ev.dataTransfer)) return; // painel, pasta ou canteiro sendo movido
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      host.classList.add('soltando');
    }, true);
    host.addEventListener('dragleave', () => host.classList.remove('soltando'), true);
    host.addEventListener('drop', async ev => {
      if (arrastoNosso(ev.dataTransfer)) return;
      ev.preventDefault();
      ev.stopPropagation();
      host.classList.remove('soltando');
      focar(sessao.id);
      const dt = ev.dataTransfer;

      // Vindo do Explorer do VS Code: lista de URIs, o host converte em caminho.
      let uris = [];
      const doCode = dt.getData('application/vnd.code.uri-list');
      if (doCode) {
        try { uris = JSON.parse(doCode); } catch (_) { uris = doCode.split(/\r?\n/); }
      }
      if (!uris.length) uris = (dt.getData('text/uri-list') || '').split(/\r?\n/);
      uris = uris.map(u => String(u).trim()).filter(u => u && !u.startsWith('#'));
      if (uris.length) {
        vscode.postMessage({ t: 'soltarUris', id: sessao.id, uris });
        return;
      }

      // Gerenciador de fora (File Pilot e afins) que entrega o caminho como
      // texto: usa ele em vez de copiar o conteudo.
      const texto = (dt.getData('text/plain') || '').trim();
      const linhas = texto.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (linhas.length && linhas.every(l => ABSOLUTO.test(l) || l.startsWith('\\\\'))) {
        vscode.postMessage({ t: 'soltarCaminhos', id: sessao.id, caminhos: linhas });
        return;
      }

      // Vindo do Explorador do Windows: o webview nao ve o caminho, so o
      // conteudo. O host grava numa pasta temporaria e cola esse caminho.
      await mandarArquivos(sessao, reg, [...dt.files]);
    }, true);
  }

  async function mandarArquivos(sessao, reg, arquivos) {
    for (const arq of arquivos) {
      if (arq.size > LIMITE_SOLTAR) {
        reg.term.write('\r\n\x1b[33m' + arq.name + ' passa de 25 MB, nao foi anexado.\x1b[0m\r\n');
        continue;
      }
      const base64 = paraBase64(new Uint8Array(await arq.arrayBuffer()));
      vscode.postMessage({ t: 'soltarArquivo', id: sessao.id, nome: arq.name || 'foto.png', base64 });
    }
  }

  const LIMITE_SOLTAR = 25 * 1024 * 1024;

  function paraBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  // ---------- rodape: modelo e esforco ----------

  // A lista vem do host junto com o estado: [{ familia, id, rotulo }].
  let MODELOS = [];
  let BUILD_WINDOWS = 0;   // vem do host; liga o modo ConPTY do xterm
  const APELIDOS = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
  const ESFORCOS = [['', 'Padrão'], ['low', 'Baixo'], ['medium', 'Médio'], ['high', 'Alto'], ['xhigh', 'Extra alto'], ['max', 'Máximo']];
  const rotulo = (lista, v) => (lista.find(x => x[0] === (v || '')) || lista[0])[1];

  function rotuloModelo(id) {
    if (!id) return 'Modelo padrão';
    const m = MODELOS.find(x => x.id === id);
    return m ? m.rotulo : (APELIDOS[id] || id);
  }

  // Mesmo comando que voce digitaria. Sessao encerrada so guarda a escolha:
  // o texto iria para o PowerShell, nao para o claude.
  function comando(sessaoId, texto) {
    const r = terms.get(sessaoId);
    if (!r || !r.vivo) return;
    vscode.postMessage({ t: 'entrada', id: sessaoId, dados: texto });
    setTimeout(() => vscode.postMessage({ t: 'entrada', id: sessaoId, dados: '\r' }), 40);
  }

  let menuAberto = null;
  function fecharMenu() {
    if (menuAberto) menuAberto.remove();
    menuAberto = null;
  }
  document.addEventListener('mousedown', ev => {
    if (menuAberto && !menuAberto.contains(ev.target) && !ev.target.closest('.pilula')) fecharMenu();
    if (balao && !balao.el.contains(ev.target) && !ev.target.closest('.aba-contexto')) fecharBalaoContexto();
  });
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape') return;
    fecharMenu();
    fecharBalaoContexto();
  });

  // O id que a status line manda pode vir com sufixo, ex.: claude-opus-5-5[1m].
  const semSufixo = id => String(id || '').replace(/\[.*\]$/, '');

  // O que vale de verdade: o que o claude disse; enquanto nao disse, a escolha salva.
  function modeloAtual(sessao) {
    const r = reais.get(sessao.id);
    return r && r.modelo ? semSufixo(r.modelo) : (sessao.modelo || '');
  }
  function esforcoAtual(sessao) {
    const r = reais.get(sessao.id);
    return r && r.esforco ? r.esforco : (sessao.esforco || '');
  }

  function criarRodape(sessao, reg) {
    const el = document.createElement('div');
    el.className = 'rodape';
    const pil = document.createElement('button');
    pil.className = 'pilula';
    pil.setAttribute('aria-haspopup', 'menu');

    const atualizar = () => {
      const real = reais.get(sessao.id);
      const confirmado = !!(real && (real.modelo || real.nomeModelo)) && !reg.trocando;
      const m = document.createElement('span');
      const e = document.createElement('span');
      e.className = 'meta';
      if (real && (real.modelo || real.nomeModelo)) {
        m.textContent = real.nomeModelo || rotuloModelo(semSufixo(real.modelo));
        e.textContent = real.esforco ? rotulo(ESFORCOS, real.esforco) : '';
      } else {
        m.textContent = rotuloModelo(sessao.modelo);
        e.textContent = sessao.esforco ? rotulo(ESFORCOS, sessao.esforco) : 'esforço padrão';
      }
      if (reg.trocando) m.textContent += ' …';
      pil.classList.toggle('incerto', !confirmado);
      pil.title = confirmado
        ? 'Rodando agora, conforme o claude. Clique para trocar.'
        : 'Ainda não confirmado pelo claude. Clique para trocar.';
      pil.replaceChildren(m, e);
    };
    reg.atualizarPilula = atualizar;
    atualizar();

    pil.addEventListener('click', ev => {
      ev.stopPropagation();
      const eraEste = menuAberto && menuAberto.dataset.dono === sessao.id;
      fecharMenu();
      if (eraEste) return;
      menuAberto = montarMenu(sessao, reg);
      menuAberto.dataset.dono = sessao.id;
      document.body.appendChild(menuAberto);
      // O painel corta o que vaza; o menu fica solto na tela, acima da pilula.
      const r = pil.getBoundingClientRect();
      const larg = menuAberto.offsetWidth;
      menuAberto.style.left = Math.max(4, Math.min(r.left, window.innerWidth - larg - 4)) + 'px';
      menuAberto.style.bottom = (window.innerHeight - r.top + 6) + 'px';
    });

    const mic = botao('ditar', TITULO_DITAR, ICONE.ditar);
    mic.classList.toggle('ligado', ditandoEm === sessao.id);
    mic.addEventListener('mousedown', ev => ev.preventDefault());   // nao tira o foco do prompt
    mic.addEventListener('click', ev => {
      ev.stopPropagation();
      vscode.postMessage({ t: 'ditar', id: sessao.id });
    });
    el.append(pil, mic);
    el.addEventListener('mousedown', () => focar(sessao.id, false));
    return el;
  }

  // Ate a status line confirmar, a pilula mostra "…". Se o claude recusar a
  // troca, a confirmacao traz o modelo que ficou, e e ele que aparece.
  function marcarTrocando(reg) {
    reg.trocando = true;
    clearTimeout(reg.esperaTroca);
    reg.esperaTroca = setTimeout(() => { reg.trocando = false; reg.atualizarPilula(); }, 8000);
    reg.atualizarPilula();
  }

  function montarMenu(sessao, reg) {
    const m = document.createElement('div');
    m.className = 'menu';
    m.setAttribute('role', 'menu');
    const titulo = t => {
      const h = document.createElement('div');
      h.className = 'menu-titulo';
      h.textContent = t;
      return h;
    };
    const vivo = () => reg.vivo;
    const atual = modeloAtual(sessao);

    const escolherModelo = id => {
      sessao.modelo = id;
      salvar();
      if (id && vivo()) {
        comando(sessao.id, '/model ' + id);
        marcarTrocando(reg);
      } else {
        reg.atualizarPilula();
      }
      fecharMenu();
    };

    m.appendChild(titulo('Modelo'));
    const padrao = document.createElement('button');
    padrao.className = 'menu-op';
    padrao.setAttribute('role', 'menuitemradio');
    padrao.setAttribute('aria-checked', sessao.modelo ? 'false' : 'true');
    const mk = document.createElement('span');
    mk.className = 'marca';
    mk.textContent = sessao.modelo ? '' : '✓';
    const tp = document.createElement('span');
    tp.textContent = 'Padrão do Claude';
    padrao.append(mk, tp);
    padrao.addEventListener('click', () => escolherModelo(''));
    m.appendChild(padrao);

    // Uma linha por familia, versoes lado a lado: "Opus  5.5  5  4.8".
    const familias = [...new Set(MODELOS.map(x => x.familia))];
    familias.forEach(fam => {
      const linha = document.createElement('div');
      linha.className = 'menu-familia';
      const nome = document.createElement('span');
      nome.className = 'familia-nome';
      nome.textContent = fam;
      linha.appendChild(nome);
      MODELOS.filter(x => x.familia === fam).forEach(x => {
        const b = document.createElement('button');
        b.textContent = x.rotulo.slice(fam.length).trim();
        b.title = x.rotulo + ' (' + x.id + ')';
        b.setAttribute('aria-label', x.rotulo);
        b.setAttribute('aria-pressed', atual === x.id ? 'true' : 'false');
        b.addEventListener('click', () => escolherModelo(x.id));
        linha.appendChild(b);
      });
      m.appendChild(linha);
    });

    const sep = document.createElement('div');
    sep.className = 'menu-sep';
    m.append(sep, titulo('Esforço'));

    const grade = document.createElement('div');
    grade.className = 'menu-grade';
    const esforco = esforcoAtual(sessao);
    ESFORCOS.forEach(([v, r]) => {
      const b = document.createElement('button');
      b.textContent = r;
      b.setAttribute('aria-pressed', esforco === v ? 'true' : 'false');
      b.addEventListener('click', () => {
        sessao.esforco = v;
        salvar();
        if (v && vivo()) {
          comando(sessao.id, '/effort ' + v);
          marcarTrocando(reg);
        } else {
          reg.atualizarPilula();
        }
        grade.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      });
      grade.appendChild(b);
    });
    m.appendChild(grade);

    const nota = document.createElement('div');
    nota.className = 'menu-nota';
    nota.textContent = '"Padrão" vale a partir do próximo reinício.';
    m.appendChild(nota);
    return m;
  }

  // Abre o xterm no host (precisa estar visivel para medir) e pede o processo.
  function garantirAberto(sessao) {
    const reg = criarTerm(sessao);
    if (reg.aberto) return;
    if (!reg.host.isConnected || reg.host.offsetWidth === 0) return;
    reg.term.open(reg.host);
    reg.aberto = true;
    try { reg.fit.fit(); } catch (_) { /* host ainda sem tamanho */ }
    reg.cols = reg.term.cols;
    reg.rows = reg.term.rows;
    // Sessao vinda do estado salvo retoma a conversa que o claude informou.
    pedirProcesso(sessao, reg, restauradas.delete(sessao.id) && !!sessao.conversa);
  }

  // O host segurou a sessao (freio de sessoes novas): ela so sobe quando voce
  // clica nela, retomando a conversa que tinha.
  function soltarSegurada(sessaoId) {
    const reg = terms.get(sessaoId);
    const g = guiaDaSessao(sessaoId);
    if (!reg || !reg.segurada || !reg.aberto || !g) return;
    reg.segurada = false;
    const s = Arvore.achar(g.raiz, sessaoId).no;
    reg.term.write('\x1b[2m[abrindo]\x1b[0m\r\n');
    pedirProcesso(s, reg, !!s.conversa, true);
  }

  // clique: foi voce que pediu; com o teto cheio o host mostra quais fechar.
  function pedirProcesso(sessao, reg, retomar, clique = false) {
    vscode.postMessage({
      t: 'abrir', id: sessao.id, cwd: sessao.pasta, cols: reg.cols, rows: reg.rows,
      modelo: sessao.modelo, esforco: sessao.esforco,
      conversa: sessao.conversa || '', transcrito: sessao.transcrito || '', retomar, clique,
      pedido: sessao.pedido || '',   // semente plantada: o primeiro pedido
    });
  }

  function ajustar(sessaoId) {
    const reg = terms.get(sessaoId);
    if (!reg || !reg.aberto || reg.host.offsetWidth === 0) return;
    try { reg.fit.fit(); } catch (_) { return; }
    if (reg.term.cols !== reg.cols || reg.term.rows !== reg.rows) {
      reg.cols = reg.term.cols;
      reg.rows = reg.term.rows;
      vscode.postMessage({ t: 'tamanho', id: sessaoId, cols: reg.cols, rows: reg.rows });
    }
  }

  let ajustePendente = false;
  function ajustarVisiveis() {
    if (ajustePendente) return;
    ajustePendente = true;
    requestAnimationFrame(() => {
      ajustePendente = false;
      visiveis().forEach(g => Arvore.sessoes(g.raiz).forEach(s => {
        garantirAberto(s);
        ajustar(s.id);
      }));
    });
  }

  const observador = new ResizeObserver(ajustarVisiveis);
  observador.observe(elPalco);

  function destruirTerm(sessaoId) {
    const reg = terms.get(sessaoId);
    if (!reg) return;
    reg.term.dispose();
    reg.host.remove();
    reg.rodape.remove();
    terms.delete(sessaoId);
  }

  // levarFoco=false quando o clique foi no rodape: so marca a sessao.
  // As 10 sessoes usadas por ultimo, para a lista Recentes no topo da lateral.
  function recentes() {
    return guias.flatMap(g => Arvore.sessoes(g.raiz).filter(s => s.usada).map(s => ({ g, s })))
      .sort((x, y) => y.s.usada - x.s.usada).slice(0, 10);
  }

  function marcarUso(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    if (!g) return;
    const s = Arvore.achar(g.raiz, sessaoId).no;
    const antes = recentes().map(r => r.s.id).join();
    s.usada = Date.now();
    if (recentes().map(r => r.s.id).join() === antes) return;   // ordem igual: nada muda na tela
    salvar();
    redesenharLateral();
  }

  // Anotando ou renomeando na lateral, redesenhar apagaria o campo; com uma
  // sessao sendo arrastada, tiraria da tela quem esta na mao.
  function redesenharLateral() {
    if (estilo !== 'lateral' || sessaoDaqui || elGuias.querySelector('.editando')) return;
    desenharGuias();
    desenharAvisos();
  }

  function focar(sessaoId, levarFoco = true) {
    marcarUso(sessaoId);
    vscode.postMessage({ t: 'foco', id: sessaoId });
    if (sessaoAtiva !== sessaoId) {
      sessaoAtiva = sessaoId;
      // No empilhado varias guias estao na tela: ativa e a do painel clicado.
      const g = guiaDaSessao(sessaoId);
      if (g) guiaAtiva = g.id;
      document.querySelectorAll('.sessao, .item-sessao').forEach(el => {
        el.classList.toggle('ativa', el.dataset.id === sessaoId);
      });
    }
    marcarVistas([sessaoId]);
    soltarSegurada(sessaoId);
    if (!levarFoco) return;
    const reg = terms.get(sessaoId);
    if (reg && reg.aberto) reg.term.focus();
  }

  // ---------- acoes ----------

  function novaGuia(pasta, canteiro) {
    const s = Arvore.sessao(pasta);
    const g = { id: Arvore.novoId('g'), nome: nomeDe(pasta), pasta, raiz: s };
    if (grupos && grupos.length) {
      const atual = guiaDe(guiaAtiva);
      g.canteiro = canteiro || (atual && grupoDe(atual).id) || grupos[0].id;
      const gr = grupoDe(g);
      if (gr) gr.aberto = true;
    }
    guias.push(g);
    guiaAtiva = g.id;
    sessaoAtiva = s.id;
    salvar();
    desenhar();
  }

  function dividir(sessaoId, eixo) {
    const g = guiaDaSessao(sessaoId);
    if (!g) return;
    const atual = Arvore.achar(g.raiz, sessaoId).no;
    const nova = Arvore.sessao(atual.pasta, atual); // herda modelo e esforco
    g.raiz = Arvore.dividir(g.raiz, sessaoId, eixo, nova);
    sessaoAtiva = nova.id;
    salvar();
    desenharPalco(g);
  }

  // PiP: a sessao continua sendo desta guia, mas quem a desenha passa a ser a
  // janela flutuante. O terminal daqui morre para nao brigar pelo tamanho do
  // processo; volta sozinho quando a janela fecha.
  function flutuarSessao(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    if (!g) return;
    const achado = Arvore.achar(g.raiz, sessaoId);
    if (!achado) return;
    vscode.postMessage({ t: 'flutuar', id: sessaoId, nome: rotuloSessao(achado.no) });
    achado.no.flutuando = true;
    destruirTerm(sessaoId);
    salvar();
    desenharPalco(g);
  }

  function devolverSessao(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    if (!g) return;
    const achado = Arvore.achar(g.raiz, sessaoId);
    if (!achado || !achado.no.flutuando) return;
    delete achado.no.flutuando;
    salvar();
    desenharPalco(g);
  }

  function fecharSessao(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    if (!g) return;
    vscode.postMessage({ t: 'fechar', id: sessaoId });
    destruirTerm(sessaoId);
    const raiz = Arvore.fechar(g.raiz, sessaoId);
    if (raiz === null) {
      fecharGuia(g.id);
      return;
    }
    g.raiz = raiz;
    if (sessaoAtiva === sessaoId) sessaoAtiva = Arvore.primeira(raiz).id;
    salvar();
    desenharPalco(g);
  }

  // ---------- colheita: a conversa acabou ----------

  // Colher fecha o painel e o claude, e guarda a conversa no caderno (Paradas,
  // no pe da lateral), de onde Retomar abre ela de novo.
  function colherSessao(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    if (!g) return;
    const s = Arvore.achar(g.raiz, sessaoId).no;
    vscode.postMessage({ t: 'colhido', registro: {
      id: s.id, pasta: s.pasta, nome: rotuloSessao(s), conversa: s.conversa || '', transcrito: s.transcrito || '',
      modelo: s.modelo || '', esforco: s.esforco || '', guia: g.nome, canteiro: g.canteiro || canteiroId,
    } });
    naoVistas.delete(sessaoId);
    fecharSessao(sessaoId);
  }

  // Canteiro recolhido esconde a pasta: abre os dois para ela aparecer.
  function mostrarGuia(g) {
    g.aberta = true;
    const gr = grupoDe(g);
    if (gr && gr.aberto === false) {
      gr.aberto = true;
      vscode.postMessage({ t: 'grupo', canteiro: gr.id, aberto: true });
    }
  }

  function irParaSessao(g, s) {
    mostrarGuia(g);
    guiaAtiva = g.id;
    sessaoAtiva = s.id;
    salvar();
    desenhar();
    requestAnimationFrame(() => focar(s.id));
  }

  // Parada volta para a barra: o clique conta como uso.
  function retomarParada(g, s) {
    s.usada = Date.now();
    irParaSessao(g, s);
  }

  // Colhida volta como painel novo na pasta dela (ou numa guia nova), na
  // mesma conversa.
  function retomarColhida(reg) {
    const nova = Arvore.sessao(reg.pasta, reg);
    nova.conversa = reg.conversa || '';
    nova.transcrito = reg.transcrito || '';
    nova.nome = reg.nome && reg.nome !== nomeDe(reg.pasta) ? reg.nome : '';
    nova.usada = Date.now();
    if (nova.conversa) restauradas.add(nova.id);
    const k = chavePasta(reg.pasta);
    let g = guias.find(x => chavePasta(x.pasta) === k && (!grupos || x.canteiro === reg.canteiro))
      || guias.find(x => chavePasta(x.pasta) === k);
    if (g) {
      g.raiz = Arvore.dividir(g.raiz, Arvore.primeira(g.raiz).id, 'linha', nova);
    } else {
      g = { id: Arvore.novoId('g'), nome: reg.guia || nomeDe(reg.pasta), pasta: reg.pasta, raiz: nova };
      if (grupos && grupos.length) g.canteiro = grupos.some(x => x.id === reg.canteiro) ? reg.canteiro : grupos[0].id;
      guias.push(g);
    }
    vscode.postMessage({ t: 'retomado', id: reg.id });
    irParaSessao(g, nova);
  }

  // Semente vira conversa: painel novo na pasta, com o texto como primeiro
  // pedido (o host digita quando o claude estiver pronto).
  function plantar(g, semente) {
    const base = Arvore.primeira(g.raiz);
    const nova = Arvore.sessao(g.pasta, base);
    nova.pedido = semente.texto;
    nova.usada = Date.now();
    g.raiz = Arvore.dividir(g.raiz, base.id, 'linha', nova);
    vscode.postMessage({ t: 'semente', pasta: g.pasta, remover: semente.id });
    irParaSessao(g, nova);
  }

  function fecharGuia(guiaId) {
    const g = guiaDe(guiaId);
    if (!g) return;
    Arvore.sessoes(g.raiz).forEach(s => {
      vscode.postMessage({ t: 'fechar', id: s.id });
      destruirTerm(s.id);
      reais.delete(s.id);
      naoVistas.delete(s.id);
    });
    const p = palcos.get(guiaId);
    if (p) p.remove();
    palcos.delete(guiaId);
    const i = guias.indexOf(g);
    guias.splice(i, 1);
    if (guiaAtiva === guiaId) {
      const vizinha = guias[Math.min(i, guias.length - 1)];
      guiaAtiva = vizinha ? vizinha.id : null;
      sessaoAtiva = vizinha ? Arvore.primeira(vizinha.raiz).id : null;
    }
    salvar();
    desenhar();
  }

  function reiniciar(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    const reg = terms.get(sessaoId);
    if (!g || !reg) return;
    const s = Arvore.achar(g.raiz, sessaoId).no;
    reg.term.reset();
    reg.vivo = true;
    reais.delete(sessaoId);
    reg.trocando = false;
    reg.atualizarPilula();
    marcarEstado(sessaoId);
    // Reiniciar comeca uma conversa nova; a antiga continua no /resume.
    s.conversa = '';
    s.transcrito = '';
    salvar();
    vscode.postMessage({
      t: 'reiniciar', id: sessaoId, cwd: s.pasta, cols: reg.term.cols, rows: reg.term.rows,
      modelo: s.modelo, esforco: s.esforco,
    });
  }

  // ---------- avisos ----------

  // A sessao esta na tela agora? Guia ativa, painel visivel e janela com foco.
  function naTela(sessaoId) {
    const g = guiaDaSessao(sessaoId);
    return !!g && visiveis().includes(g) && document.visibilityState === 'visible' && document.hasFocus();
  }

  function marcarVistas(ids) {
    let mudou = false;
    ids.forEach(id => { if (naoVistas.delete(id)) mudou = true; });
    if (mudou) desenharAvisos();
  }

  let audio = null;
  function bipe(tipo) {
    if (!somLigado) return;
    try {
      audio = audio || new AudioContext();
      const agora = audio.currentTime;
      // respondeu: um bipe; esperando voce: dois, mais agudos.
      (tipo === 'atencao' ? [0, 0.16] : [0]).forEach(atraso => {
        const osc = audio.createOscillator();
        const vol = audio.createGain();
        osc.frequency.value = tipo === 'atencao' ? 1040 : 784;
        vol.gain.setValueAtTime(0.0001, agora + atraso);
        vol.gain.exponentialRampToValueAtTime(0.09, agora + atraso + 0.01);
        vol.gain.exponentialRampToValueAtTime(0.0001, agora + atraso + 0.14);
        osc.connect(vol).connect(audio.destination);
        osc.start(agora + atraso);
        osc.stop(agora + atraso + 0.15);
      });
    } catch (_) { /* sem audio: o aviso visual basta */ }
  }

  function receberEvento(id, tipo, mensagem) {
    if (naTela(id)) return; // voce ja esta olhando
    // "esperando voce" vale mais que "respondeu": nao rebaixa.
    if (naoVistas.get(id) !== 'atencao') naoVistas.set(id, tipo);
    desenharAvisos();
    bipe(tipo);
    const g = guiaDaSessao(id);
    const s = g && Arvore.achar(g.raiz, id).no;
    const curto = s ? rotuloSessao(s) : 'Sessão';
    const titulo = g ? (curto === g.nome ? g.nome : g.nome + ' · ' + curto) : curto;
    vscode.postMessage({ t: 'avisar', id, tipo, mensagem, titulo });
  }

  // Bolinha na sessao e na guia; laranja = esperando voce.
  function desenharAvisos() {
    const pior = ids => {
      let r = null;
      ids.forEach(id => {
        const t = naoVistas.get(id);
        if (t === 'atencao') r = 'atencao';
        else if (t && !r) r = t;
      });
      return r;
    };
    document.querySelectorAll('.sessao').forEach(el => {
      const t = naoVistas.get(el.dataset.id);
      el.classList.toggle('aviso-respondeu', t === 'respondeu');
      el.classList.toggle('aviso-atencao', t === 'atencao');
      const rot = el.querySelector('.aviso');
      if (rot) rot.textContent = t === 'atencao' ? 'esperando você' : t === 'respondeu' ? 'respondeu' : '';
    });
    document.querySelectorAll('.item-sessao').forEach(el => {
      el.dataset.aviso = naoVistas.get(el.dataset.id) || '';
    });
    document.querySelectorAll('.cab-grupo').forEach(el => {
      const gr = (grupos || []).find(x => x.id === el.dataset.id);
      el.dataset.aviso = gr ? (pior(guiasDoGrupo(gr).flatMap(g => Arvore.sessoes(g.raiz).map(s => s.id))) || '') : '';
    });
    document.querySelectorAll('.guia, .cab-pasta').forEach(el => {
      const g = guiaDe(el.dataset.id);
      el.dataset.aviso = g ? (pior(Arvore.sessoes(g.raiz).map(s => s.id)) || '') : '';
    });
    avisarAba(pior([...naoVistas.keys()]) || '');
  }

  // A aba do canteiro e do VS Code, fora do nosso CSS: o host pisca o titulo.
  let avisoDaAba = null;
  function avisarAba(tipo) {
    if (tipo === avisoDaAba) return;
    avisoDaAba = tipo;
    vscode.postMessage({ t: 'avisoAba', tipo });
  }

  // Voltou para a janela: o que esta na tela conta como visto.
  window.addEventListener('focus', () => {
    visiveis().forEach(g => marcarVistas(Arvore.sessoes(g.raiz).map(s => s.id)));
  });

  // ---------- nome da sessao ----------

  const rotuloSessao = s => s.nome || nomeDe(s.pasta);
  // O titulo do claude vem com sinal de estado na frente (✳, spinner).
  const semSinal = t => String(t || '').replace(/^[^\p{L}\p{N}]+/u, '');

  // ---------- onde parou, paradas, sementes ----------

  // Mesma conta do host: a semente e da pasta, nao da guia.
  const chavePasta = p => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const sementesDe = g => sementes[chavePasta(g.pasta)] || [];
  const diasParada = s => Arvore.parada(s, (resumos.get(s.id) || {}).pedido, Date.now(), paradaDias);

  function colhidasNaSemana() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));   // segunda-feira
    return caderno.filter(r => r.quando >= d.getTime()).length;
  }

  // Trabalhando: o claude poe um sinal girando no titulo; parado, e o ✳.
  function trabalhando(s) {
    const reg = terms.get(s.id);
    return !!reg && reg.aberto && reg.vivo && !reg.segurada && /^[^\p{L}\p{N}\s✳]/u.test(s.nome || '');
  }

  // A segunda linha da sessao na lateral: a ultima coisa que o claude disse.
  function bilheteDe(s) {
    if (trabalhando(s)) return { texto: 'trabalhando…', classe: 'trabalhando' };
    const r = resumos.get(s.id);
    if (!r || !r.fala) return null;
    return { texto: r.fala, classe: r.pergunta ? 'pergunta' : '' };
  }

  function pintarBilhete(s, el) {
    const b = bilheteDe(s);
    el.textContent = b ? b.texto : '';
    el.title = b ? b.texto : '';
    el.className = 'bil' + (b && b.classe ? ' ' + b.classe : '');
    el.hidden = !b;
  }

  function atualizarBilhete(s) {
    document.querySelectorAll('.item-sessao[data-id="' + s.id + '"] .bil').forEach(el => pintarBilhete(s, el));
  }

  // Redesenha so o rotulo da sessao.
  function atualizarNome(s) {
    atualizarBilhete(s);
    document.querySelectorAll('.item-sessao[data-id="' + s.id + '"] .nome').forEach(x => { x.textContent = rotuloSessao(s); });
    const el = document.querySelector('.sessao[data-id="' + s.id + '"] .nome');
    if (!el || el.classList.contains('editando')) return;
    el.textContent = rotuloSessao(s);
    el.classList.toggle('herdado', !s.nome);
  }

  // O nome vira um campo ali mesmo: Enter salva, Esc desiste, vazio volta ao
  // nome da pasta. Sem dialogo, porque voce renomeia varias seguidas.
  function renomearSessao(s, elNome) {
    editarNome(elNome, s.nome || '', nomeDe(s.pasta), 'Nome desta sessão', '.barra', novo => {
      const mudou = novo !== (s.nome || '');
      s.nome = novo;
      salvar();
      // /rename muda a conversa no claude, nao so o rotulo daqui: o nome
      // novo vale no /resume e em qualquer outra janela.
      if (mudou && novo) comando(s.id, '/rename ' + novo);
    }, () => {
      elNome.textContent = rotuloSessao(s);
      elNome.classList.toggle('herdado', !s.nome);
      atualizarNome(s);
    });
  }

  // Guia guarda o nome escolhido em g.nome; vazio volta ao nome da pasta.
  function renomearGuia(g, elNome) {
    editarNome(elNome, g.nome === nomeDe(g.pasta) ? '' : g.nome, nomeDe(g.pasta), 'Nome desta guia', '.guia, .cab-pasta', novo => {
      g.nome = novo || nomeDe(g.pasta);
      salvar();
    }, () => { elNome.textContent = g.nome; });
  }

  function editarNome(elNome, valor, vazio, rotulo, seletorArrastavel, guardar, redesenhar) {
    if (elNome.querySelector('input')) return;
    const campo = document.createElement('input');
    campo.className = 'campo-nome';
    campo.value = valor;
    campo.placeholder = vazio;
    campo.setAttribute('aria-label', rotulo);
    campo.title = 'Enter salva, Esc desiste, vazio volta ao nome da pasta';

    // Pai arrastavel impede selecionar texto dentro do campo.
    const barra = elNome.closest(seletorArrastavel);
    if (barra) barra.draggable = false;

    let encerrado = false;
    const encerrar = ok => {
      if (encerrado) return;
      encerrado = true;
      if (barra) barra.draggable = true;
      if (ok) guardar(campo.value.trim());
      elNome.classList.remove('editando');
      redesenhar();
    };
    campo.addEventListener('keydown', ev => {
      ev.stopPropagation(); // Ctrl+\ e companhia nao valem enquanto digita
      if (ev.key === 'Enter') { ev.preventDefault(); encerrar(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); encerrar(false); }
    });
    campo.addEventListener('blur', () => encerrar(true));
    campo.addEventListener('mousedown', ev => ev.stopPropagation());

    elNome.classList.add('editando');
    elNome.replaceChildren(campo);
    campo.focus();
    campo.select();
  }

  // Botao destrutivo pede o segundo clique em ate 3 s, sem dialogo.
  function confirmarNoBotao(botao, rotulo, acao) {
    if (botao.dataset.armado === '1') {
      acao();
      return;
    }
    botao.dataset.armado = '1';
    const original = botao.innerHTML;
    botao.classList.add('armado');
    botao.textContent = rotulo;
    setTimeout(() => {
      if (!botao.isConnected) return;
      botao.dataset.armado = '';
      botao.classList.remove('armado');
      botao.innerHTML = original;
    }, 3000);
  }

  // ---------- desenho ----------

  const ICONE = {
    lado: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><line x1="8" y1="2.5" x2="8" y2="13.5"/></svg>',
    baixo: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><line x1="2" y1="8" x2="14" y2="8"/></svg>',
    reiniciar: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.6-3.7"/><polyline points="13 2.5 13 5 10.5 5"/></svg>',
    renomear: '<svg viewBox="0 0 16 16"><path d="M11.5 2.5 13.5 4.5 5.5 12.5 3 13 3.5 10.5z"/></svg>',
    fechar: '<svg viewBox="0 0 16 16"><line x1="4" y1="4" x2="12" y2="12"/><line x1="12" y1="4" x2="4" y2="12"/></svg>',
    ditar: '<svg viewBox="0 0 16 16"><rect x="6" y="1.5" width="4" height="8" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0"/><line x1="8" y1="12" x2="8" y2="14.5"/></svg>',
    anexar: '<svg viewBox="0 0 16 16"><path d="M13 7.5 8.2 12.3a3 3 0 0 1-4.2-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4L10 4.9"/></svg>',
    flutuar: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="9" height="7" rx="1.2"/><rect x="5.5" y="6.5" width="9" height="7" rx="1.2"/></svg>',
    sempre: '<svg viewBox="0 0 16 16"><path d="M6 2h4l-.5 4 2.5 2.5H4L6.5 6z"/><line x1="8" y1="8.5" x2="8" y2="14"/></svg>',
    mudou: '<svg viewBox="0 0 16 16"><line x1="8" y1="2.5" x2="8" y2="8.5"/><line x1="5" y1="5.5" x2="11" y2="5.5"/><line x1="5" y1="12.5" x2="11" y2="12.5"/></svg>',
    obsidian: '<svg viewBox="0 0 16 16"><path d="M8 1.5 12.5 6 11 13.5 8 14.5 4 12 3.5 6z"/><path d="M8 1.5 7 7l1 7.5"/></svg>',
    seta: '<svg viewBox="0 0 16 16"><polyline points="6 4 10 8 6 12"/></svg>',
    mais: '<svg viewBox="0 0 16 16"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg>',
    expandir: '<svg viewBox="0 0 16 16"><polyline points="4 4 8 7 12 4"/><polyline points="4 9 8 12 12 9"/></svg>',
    recolher: '<svg viewBox="0 0 16 16"><polyline points="4 7 8 4 12 7"/><polyline points="4 12 8 9 12 12"/></svg>',
    estilo_guias: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><line x1="2" y1="6" x2="14" y2="6"/><line x1="6.5" y1="2.5" x2="6.5" y2="6"/></svg>',
    estilo_lateral: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><line x1="6" y1="2.5" x2="6" y2="13.5"/></svg>',
    estilo_empilhado: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="5" rx="1"/><rect x="2" y="9" width="12" height="5" rx="1"/></svg>',
    colher: '<svg viewBox="0 0 16 16"><polyline points="3.5 8.5 6.5 11.5 12.5 4.5"/></svg>',
    broto: '<svg viewBox="0 0 16 16"><path d="M8 14V8"/><path d="M8 8C8 5 6 3.5 3 3.5 3 6.5 5 8 8 8z"/><path d="M8 9.5c0-2.5 1.8-4 4.5-4 0 2.7-1.8 4-4.5 4z"/></svg>',
    contexto: '<svg viewBox="0 0 16 16"><path d="M4 2.5h5l3 3v8H4z"/><polyline points="8.8 2.6 8.8 5.6 11.9 5.6"/><line x1="6" y1="8.5" x2="10" y2="8.5"/><line x1="6" y1="11" x2="10" y2="11"/></svg>',
  };

  // Sessao que recebe o ditado de fora agora (o host avisa).
  let ditandoEm = null;
  const TITULO_DITAR = 'Ditar de fora: com qualquer janela na frente, o que você fala vai para o prompt desta sessão (clique de novo para parar)';

  const TITULO_SEMPRE = {
    true: 'Sempre ativa: sobe sozinha ao abrir o VS Code (clique para soltar)',
    false: 'Fixar: esta sessão sobe sozinha ao abrir o VS Code, para a Nina',
  };

  function botao(acao, titulo, icone) {
    const b = document.createElement('button');
    b.className = 'acao';
    b.title = titulo;
    b.setAttribute('aria-label', titulo);
    b.dataset.acao = acao;
    b.innerHTML = icone;
    return b;
  }

  function marcarEstado(sessaoId) {
    const el = document.querySelector('.sessao[data-id="' + sessaoId + '"] .estado');
    const reg = terms.get(sessaoId);
    if (!el || !reg) return;
    el.textContent = reg.vivo ? '' : 'encerrada';
    el.classList.toggle('morta', !reg.vivo);
  }

  // Onde o painel arrastado vai cair: a borda mais proxima, ou o centro
  // (troca as duas de lugar) quando o ponteiro esta no miolo.
  function zonaDeSoltura(el, ev) {
    const r = el.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    const bordas = [['esquerda', x], ['direita', 1 - x], ['cima', y], ['baixo', 1 - y]];
    const perto = bordas.reduce((m, b) => (b[1] < m[1] ? b : m));
    return perto[1] < 0.25 ? perto[0] : 'centro';
  }

  // O centro so troca duas sessoes da mesma guia; vinda de outra, ela entra ao lado.
  function zonaPara(el, ev, alvo, arrastada) {
    const zona = zonaDeSoltura(el, ev);
    const g = arrastada && guiaDaSessao(arrastada);
    return zona === 'centro' && (!g || g !== guiaDaSessao(alvo)) ? 'direita' : zona;
  }

  const DICA_LEVAR = 'Arraste para outra pasta ou outro canteiro, ou clique direito para escolher o canteiro.';

  // Sessao que esta sendo arrastada desta aba.
  let sessaoDaqui = null;

  // `el` (barra do painel ou linha da lista) leva a sessao `s`; `marca` e quem
  // fica apagado durante o arraste.
  function sessaoArrastavel(el, s, marca = el) {
    const fim = () => {
      document.removeEventListener('pointerdown', fim, true);
      if (sessaoDaqui !== s.id) return;
      sessaoDaqui = null;
      marca.classList.remove('arrastada');
      document.querySelectorAll('.sessao[data-zona]').forEach(x => delete x.dataset.zona);
      redesenharLateral();   // o que chegou durante o arraste
    };
    el.draggable = true;
    el.addEventListener('dragstart', ev => {
      ev.stopPropagation();   // no empilhado a linha mora dentro da pasta, que tambem arrasta
      ev.dataTransfer.setData(TIPO_SESSAO, s.id);
      ev.dataTransfer.effectAllowed = 'move';
      marca.classList.add('arrastada');
      sessaoDaqui = s.id;
      // Elemento que sai da tela no meio nao recebe dragend: o proximo clique solta.
      document.addEventListener('pointerdown', fim, true);
    });
    el.addEventListener('dragend', fim);
    el.addEventListener('contextmenu', ev => {
      if (ev.target.closest('input')) return;
      ev.preventDefault();
      ev.stopPropagation();
      vscode.postMessage({ t: 'moverSessao', id: s.id });
    });
  }

  // Sessao muda de pasta ou de canteiro, viva. `onde`: { guia, alvo, zona }
  // entra numa pasta; { canteiro } vira pasta propria naquele canteiro.
  function transferirSessao(id, onde) {
    sessaoDaqui = null;   // a linha de origem sai da tela e o dragend nao vem
    const de = guiaDaSessao(id);
    // De outra aba: so o host ve os dois canteiros.
    if (!de) return vscode.postMessage({ t: 'receberSessao', id, ...onde });
    if (onde.guia === de.id) return;
    const gr = grupos && !onde.guia ? grupos.find(x => x.id === onde.canteiro) || grupoDe(de) : null;
    if (!onde.guia && de.raiz.id === id && grupoDe(de) === gr) return;   // ja e pasta propria ali
    const tirada = Arvore.tirarSessao(guias, id);
    guias = tirada.guias;
    const g = Arvore.porSessao(guias, tirada, onde);
    if (gr) g.canteiro = gr.id;
    // Pasta que esvaziou sai da tela; os terminais ficam.
    if (tirada.vazia && g !== de) {
      const p = palcos.get(de.id);
      if (p) p.remove();
      palcos.delete(de.id);
    }
    mostrarGuia(g);
    // A vista so acompanha a sessao que voce estava olhando: trocar de pasta
    // por causa de outra acordaria sessoes a toa.
    if (sessaoAtiva === id || !guiaDe(guiaAtiva)) {
      guiaAtiva = g.id;
      sessaoAtiva = id;
    }
    salvar();
    desenhar();
  }

  function desenharSessao(s) {
    const el = document.createElement('div');
    el.className = 'sessao' + (s.id === sessaoAtiva ? ' ativa' : '');
    el.dataset.id = s.id;

    el.addEventListener('dragover', ev => {
      if (!ev.dataTransfer.types.includes(TIPO_SESSAO)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      el.dataset.zona = zonaPara(el, ev, s.id, sessaoDaqui);
    });
    el.addEventListener('dragleave', () => { delete el.dataset.zona; });
    el.addEventListener('drop', ev => {
      const arrastada = ev.dataTransfer.getData(TIPO_SESSAO);
      delete el.dataset.zona;
      if (!arrastada || arrastada === s.id) return;
      ev.preventDefault();
      ev.stopPropagation();
      const g = guiaDaSessao(s.id);
      if (!g) return;
      const zona = zonaPara(el, ev, s.id, arrastada);
      if (guiaDaSessao(arrastada) !== g) return transferirSessao(arrastada, { guia: g.id, alvo: s.id, zona });
      g.raiz = Arvore.mover(g.raiz, arrastada, s.id, zona);
      salvar();
      desenharPalco(g);
    });

    const barra = document.createElement('div');
    barra.className = 'barra';
    sessaoArrastavel(barra, s, el);
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = rotuloSessao(s);
    nome.classList.toggle('herdado', !s.nome);
    nome.title = s.pasta + '\nDuplo clique renomeia esta sessão.'
      + '\nArraste a barra para mover o painel: borda divide, centro troca.'
      + '\n' + DICA_LEVAR;
    // Sem isto o mousedown da barra joga o foco no terminal no meio do
    // duplo clique e o campo de nome nasce e morre na mesma hora.
    nome.addEventListener('mousedown', ev => ev.stopPropagation());
    nome.addEventListener('dblclick', ev => {
      ev.stopPropagation();
      renomearSessao(s, nome);
    });
    const estado = document.createElement('span');
    estado.className = 'estado';
    const aviso = document.createElement('span');
    aviso.className = 'aviso';
    const acoes = document.createElement('span');
    acoes.className = 'acoes';
    const sempre = botao('sempre', TITULO_SEMPRE[!!s.sempre], ICONE.sempre);
    sempre.classList.toggle('ligado', !!s.sempre);
    acoes.append(
      botao('anexar', 'Anexar arquivo ao prompt', ICONE.anexar),
      sempre,
      botao('renomear', 'Renomear esta sessão', ICONE.renomear),
      botao('flutuar', 'Janela flutuante só desta sessão', ICONE.flutuar),
      botao('lado', 'Dividir ao lado (Ctrl+\\)', ICONE.lado),
      botao('baixo', 'Dividir abaixo (Ctrl+Shift+\\)', ICONE.baixo),
      botao('reiniciar', 'Reiniciar sessão', ICONE.reiniciar),
      botao('colher', 'Colher: a conversa acabou. Sai da tela e fica em Paradas, de onde volta com um clique', ICONE.colher),
      botao('fechar', 'Fechar sessão', ICONE.fechar)
    );
    acoes.addEventListener('click', ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      ev.stopPropagation();
      const a = b.dataset.acao;
      if (a === 'sempre') {
        s.sempre = !s.sempre;
        b.classList.toggle('ligado', s.sempre);
        b.title = TITULO_SEMPRE[s.sempre];
        b.setAttribute('aria-label', b.title);
        salvar();
      } else if (a === 'anexar') vscode.postMessage({ t: 'anexar', id: s.id, pasta: s.pasta });
      else if (a === 'renomear') renomearSessao(s, nome);
      else if (a === 'flutuar') flutuarSessao(s.id);
      else if (a === 'lado') dividir(s.id, 'linha');
      else if (a === 'baixo') dividir(s.id, 'coluna');
      else if (a === 'reiniciar') confirmarNoBotao(b, 'reiniciar?', () => reiniciar(s.id));
      else if (a === 'colher') colherSessao(s.id);
      else if (a === 'fechar') confirmarNoBotao(b, 'fechar?', () => fecharSessao(s.id));
    });
    // Numero que a Nina usa para chamar esta sessao.
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = s.num ? '#' + s.num : '';
    num.title = 'Número desta sessão (para a Nina)';
    barra.append(num, nome, aviso, estado, acoes);
    barra.addEventListener('mousedown', () => focar(s.id));

    if (s.flutuando) {
      const fora = document.createElement('div');
      fora.className = 'flutuando';
      const texto = document.createElement('p');
      texto.textContent = 'Esta sessão está na janela flutuante.';
      const volta = document.createElement('button');
      volta.className = 'primario';
      volta.textContent = 'Trazer de volta';
      volta.addEventListener('click', () => {
        vscode.postMessage({ t: 'fecharPip', id: s.id });
        devolverSessao(s.id);
      });
      fora.append(texto, volta);
      el.append(barra, fora);
      return el;
    }

    const reg = criarTerm(s);
    // O rodape vive fora da tela enquanto a guia esta escondida: acerta o microfone na volta.
    reg.rodape.querySelector('[data-acao="ditar"]').classList.toggle('ligado', ditandoEm === s.id);
    el.append(barra, reg.host, reg.rodape);
    return el;
  }

  function desenharNo(no) {
    if (no.tipo === 'sessao') return desenharSessao(no);
    const el = document.createElement('div');
    el.className = 'no ' + no.eixo;
    const [a, b] = no.filhos.map(desenharNo);
    a.style.flex = '1 1 ' + no.tam + '%';
    b.style.flex = '1 1 ' + (100 - no.tam) + '%';
    el.append(a, divisor(no, el, a, b), b);
    return el;
  }

  function divisor(no, paiEl, a, b) {
    const d = document.createElement('div');
    d.className = 'divisor';
    d.addEventListener('mousedown', ev => {
      ev.preventDefault();
      const lado = no.eixo === 'linha';
      const caixa = paiEl.getBoundingClientRect();
      document.body.classList.add(lado ? 'arrastando-x' : 'arrastando-y');
      const mover = e => {
        const total = lado ? caixa.width : caixa.height;
        const pos = lado ? e.clientX - caixa.left : e.clientY - caixa.top;
        no.tam = Math.min(90, Math.max(10, (pos / total) * 100));
        a.style.flex = '1 1 ' + no.tam + '%';
        b.style.flex = '1 1 ' + (100 - no.tam) + '%';
      };
      const soltar = () => {
        window.removeEventListener('mousemove', mover);
        window.removeEventListener('mouseup', soltar);
        document.body.classList.remove('arrastando-x', 'arrastando-y');
        salvar();
        ajustarVisiveis();
      };
      window.addEventListener('mousemove', mover);
      window.addEventListener('mouseup', soltar);
    });
    // Duplo clique volta a divisao para 50/50.
    d.addEventListener('dblclick', () => {
      no.tam = 50;
      a.style.flex = b.style.flex = '1 1 50%';
      salvar();
      ajustarVisiveis();
    });
    return d;
  }

  // Cor de cada pasta no empilhado, pela posicao da guia.
  const CORES = ['#2f6fb5', '#23784f', '#9a6212', '#b33a36', '#7d3f99', '#127a68', '#a8501a', '#4058c9'];
  const corDa = g => CORES[Math.max(0, guias.indexOf(g)) % CORES.length];

  function desenharPalco(g) {
    let p = palcos.get(g.id);
    if (!p) {
      p = document.createElement('div');
      p.className = 'palco-guia';
      palcos.set(g.id, p);
      elPalco.appendChild(p);
    }
    // Os hosts dos terminais sao reaproveitados: mover no DOM nao mata o xterm.
    const arvore = desenharNo(g.raiz);
    if (estilo === 'empilhado') {
      const corpo = document.createElement('div');
      corpo.className = 'palco-corpo';
      corpo.style.height = (g.altura || 320) + 'px';
      corpo.style.borderLeftColor = corDa(g);
      corpo.append(arvore);
      p.replaceChildren(cabecalhoPasta(g), corpo, alcaAltura(g, corpo));
      p.classList.toggle('recolhida', g.aberta === false);
      p.hidden = false;
    } else {
      p.classList.remove('recolhida');
      p.replaceChildren(arvore);
      p.hidden = g.id !== guiaAtiva;
    }
    if (!visiveis().includes(g)) {
      desenharAvisos();
      return;
    }
    Arvore.sessoes(g.raiz).forEach(s => alinharRolagem(terms.get(s.id)));
    if (document.hasFocus()) marcarVistas(Arvore.sessoes(g.raiz).map(s => s.id));
    desenharAvisos();
    ajustarVisiveis();
    if (sessaoAtiva && guiaDaSessao(sessaoAtiva) === g) requestAnimationFrame(() => {
      const reg = terms.get(sessaoAtiva);
      if (reg && reg.aberto) reg.term.focus();
    });
  }

  function alternarPasta(g) {
    g.aberta = g.aberta === false;
    salvar();
    desenhar();
  }

  function setaPasta(g) {
    const aberta = g.aberta !== false;
    const b = botao('seta', (aberta ? 'Recolher ' : 'Expandir ') + g.nome, ICONE.seta);
    b.classList.add('seta-pasta');
    b.setAttribute('aria-expanded', String(aberta));
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      alternarPasta(g);
    });
    return b;
  }

  // Sessao como linha de lista: clique leva ate ela (abre a pasta se preciso).
  // comBilhete: segunda linha com onde ela parou (pastas da lateral).
  function itemSessao(g, s, comBilhete = false) {
    const b = document.createElement('button');
    b.className = 'item-sessao' + (s.id === sessaoAtiva ? ' ativa' : '');
    b.dataset.id = s.id;
    b.title = s.pasta + '\n' + DICA_LEVAR;
    sessaoArrastavel(b, s);
    const ponto = document.createElement('span');
    ponto.className = 'ponto-aviso';
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = rotuloSessao(s);
    // Mesmo numero da barra do painel, o que a Nina usa para chamar a sessao.
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = s.num ? '#' + s.num : '';
    if (comBilhete) {
      b.classList.add('duas');
      const col = document.createElement('span');
      col.className = 'col';
      const linha1 = document.createElement('span');
      linha1.className = 'linha1';
      linha1.append(num, nome);
      const bil = document.createElement('span');
      col.append(linha1, bil);
      pintarBilhete(s, bil);
      b.append(ponto, col);
    } else b.append(ponto, num, nome);
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      if (estilo === 'empilhado') g.aberta = true;
      guiaAtiva = g.id;
      sessaoAtiva = s.id;
      salvar();
      desenhar();
      requestAnimationFrame(() => {
        const p = palcos.get(g.id);
        if (estilo === 'empilhado' && p) p.scrollIntoView({ block: 'nearest' });
        focar(s.id);
      });
    });
    return b;
  }

  // Cabecalho da pasta no empilhado. As sessoes ficam nele com o aviso de
  // cada uma, para ver quem chamou mesmo com a pasta recolhida.
  function cabecalhoPasta(g) {
    const cab = document.createElement('div');
    cab.className = 'cab-pasta';
    cab.dataset.id = g.id;
    cab.title = g.pasta;
    const nome = document.createElement('span');
    nome.className = 'rotulo-pasta';
    nome.style.background = corDa(g);
    nome.textContent = g.nome;
    nome.title = g.pasta + '\nDuplo clique renomeia.';
    nome.addEventListener('dblclick', ev => {
      ev.stopPropagation();
      renomearGuia(g, nome);
    });
    nome.addEventListener('click', ev => { if (nome.classList.contains('editando')) ev.stopPropagation(); });
    const lista = Arvore.sessoes(g.raiz);
    const qtd = document.createElement('span');
    qtd.className = 'qtd';
    qtd.textContent = lista.length;
    const itens = document.createElement('span');
    itens.className = 'itens-pasta';
    lista.forEach(s => itens.appendChild(itemSessao(g, s)));
    const x = botao('fechar', 'Fechar pasta e todas as sessões dela', ICONE.fechar);
    x.addEventListener('click', ev => {
      ev.stopPropagation();
      confirmarNoBotao(x, 'fechar?', () => fecharGuia(g.id));
    });
    cab.append(setaPasta(g), nome, qtd, itens, x);
    if (grupos) {
      cab.draggable = true;
      cab.addEventListener('dragstart', ev => {
        ev.dataTransfer.setData(TIPO_GUIA, g.id);
        ev.dataTransfer.effectAllowed = 'move';
        cab.classList.add('arrastada');
      });
      cab.addEventListener('dragend', () => cab.classList.remove('arrastada'));
      aceitarSolto(cab, TIPO_GUIA, (ev, id) => {
        const r = cab.getBoundingClientRect();
        moverGuia(id, grupoDe(g), g, ev.clientY < r.top + r.height / 2);
      });
    }
    aceitarSolto(cab, TIPO_SESSAO, (_ev, id) => transferirSessao(id, { guia: g.id }));
    // Clique no vazio do cabecalho abre ou recolhe, como no Planka.
    cab.addEventListener('click', ev => { if (ev.target === cab || ev.target === itens) alternarPasta(g); });
    return cab;
  }

  function alcaAltura(g, corpo) {
    const a = document.createElement('div');
    a.className = 'alca';
    a.title = 'Arraste para mudar a altura. Duplo clique volta ao padrão.';
    a.addEventListener('mousedown', ev => {
      ev.preventDefault();
      const y0 = ev.clientY;
      const h0 = corpo.offsetHeight;
      document.body.classList.add('arrastando-y');
      const mover = e => {
        g.altura = Math.max(120, Math.round(h0 + e.clientY - y0));
        corpo.style.height = g.altura + 'px';
        ajustarVisiveis();
      };
      const soltar = () => {
        window.removeEventListener('mousemove', mover);
        window.removeEventListener('mouseup', soltar);
        document.body.classList.remove('arrastando-y');
        salvar();
      };
      window.addEventListener('mousemove', mover);
      window.addEventListener('mouseup', soltar);
    });
    a.addEventListener('dblclick', () => {
      delete g.altura;
      corpo.style.height = '320px';
      salvar();
      ajustarVisiveis();
    });
    return a;
  }

  const TIPO_GUIA = 'application/x-canteiro-guia';
  const TIPO_GRUPO = 'application/x-canteiro-grupo';
  const TIPO_SESSAO = 'application/x-canteiro-sessao';

  // Arrasto nosso (painel, pasta ou canteiro mudando de lugar) nao e arquivo
  // vindo de fora: o terminal nao tem o que fazer com ele.
  function arrastoNosso(dt) {
    return !!dt && [TIPO_SESSAO, TIPO_GUIA, TIPO_GRUPO].some(t => dt.types.includes(t));
  }

  // Estilo guias: cada canteiro e uma aba do VS Code. Com as duas a vista
  // (editor dividido) a pasta atravessa arrastada da barra de uma para a barra
  // da outra. Os ouvintes abaixo pegam o que cai no vazio da barra, que entra
  // no fim da fila; em cima de uma pasta quem resolve e o ouvinte dela, que ja
  // preveniu o evento (`defaultPrevented`).
  //
  // `guiaDaqui`: pasta arrastada desta mesma aba. O realce do vazio da barra
  // seria mentira, porque soltar ali nao faz nada; so a de outra aba acende.
  let guiaDaqui = null;
  function aceitarGuiaDeOutraAba(el) {
    const vale = () => !grupos && estilo === 'guias';
    el.addEventListener('dragover', ev => {
      if (!vale() || ![TIPO_GUIA, TIPO_SESSAO].some(t => ev.dataTransfer.types.includes(t))) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      if (!guiaDaqui && !ev.target.closest('.guia')) el.classList.add('soltando-pasta');
    });
    el.addEventListener('dragleave', ev => {
      if (!el.contains(ev.relatedTarget)) el.classList.remove('soltando-pasta');
    });
    el.addEventListener('drop', ev => {
      el.classList.remove('soltando-pasta');
      if (!vale() || ev.defaultPrevented) return;
      const sessao = ev.dataTransfer.getData(TIPO_SESSAO);
      if (sessao) {   // no vazio da barra a sessao vira pasta propria deste canteiro
        ev.preventDefault();
        return transferirSessao(sessao, {});
      }
      const arrastada = ev.dataTransfer.getData(TIPO_GUIA);
      if (!arrastada || guias.some(x => x.id === arrastada)) return;   // daqui: ordem, nao mudanca
      ev.preventDefault();
      vscode.postMessage({ t: 'receberGuia', guia: arrastada });
    });
  }
  aceitarGuiaDeOutraAba(elGuias);

  const ESTILOS = [['guias', 'Estilo: guias no topo'], ['lateral', 'Estilo: lista na lateral'], ['empilhado', 'Estilo: pastas empilhadas']];

  // Guias <-> lista troca de aba: quem faz e o host. Entre os dois estilos de
  // lista e so redesenhar aqui.
  function mudarEstilo(e) {
    if (e === estilo) return;
    vscode.postMessage({ t: 'estilo', estilo: e });
    if (estilo === 'guias' || e === 'guias') return;
    estilo = e;
    document.body.dataset.estilo = e;
    desenhar();
  }

  function seletorEstilo() {
    const grupo = document.createElement('div');
    grupo.className = 'seletor-estilo';
    grupo.setAttribute('role', 'group');
    grupo.setAttribute('aria-label', 'Estilo do canteiro');
    ESTILOS.forEach(([id, titulo]) => {
      const b = botao('estilo', titulo, ICONE['estilo_' + id]);
      b.setAttribute('aria-pressed', String(id === estilo));
      b.addEventListener('click', () => mudarEstilo(id));
      grupo.appendChild(b);
    });
    return grupo;
  }

  function todasAsPastas(aberta) {
    guias.forEach(g => { g.aberta = aberta; });
    (grupos || []).forEach(gr => {
      gr.aberto = aberta;
      vscode.postMessage({ t: 'grupo', canteiro: gr.id, aberto: aberta });
    });
    salvar();
    desenhar();
  }

  // Pasta vai para o canteiro `gr` (aba unica). Com `alvo` fica antes ou
  // depois dele; sem, vai para o fim do canteiro. Os terminais seguem vivos.
  function moverGuia(id, gr, alvo, antes) {
    const g = guiaDe(id);
    if (!g || !gr) return;
    g.canteiro = gr.id;
    if (gr.aberto === false) {
      gr.aberto = true;
      vscode.postMessage({ t: 'grupo', canteiro: gr.id, aberto: true });
    }
    if (alvo) {
      if (alvo.id !== id) guias = Arvore.reordenar(guias, id, alvo.id, antes);
    } else {
      guias = guias.filter(x => x !== g);
      const ultima = guiasDoGrupo(gr).pop();
      guias.splice(ultima ? guias.indexOf(ultima) + 1 : guias.length, 0, g);
    }
    salvar();
    desenhar();
  }

  // Soltar pasta (TIPO_GUIA) ou sessao (TIPO_SESSAO) em cima de el.
  // `onde(ev, id)` diz o que fazer com ela.
  function aceitarSolto(el, tipo, onde) {
    el.addEventListener('dragover', ev => {
      if (!ev.dataTransfer.types.includes(tipo)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      el.classList.add('soltando-pasta');
    });
    el.addEventListener('dragleave', () => el.classList.remove('soltando-pasta'));
    el.addEventListener('drop', ev => {
      el.classList.remove('soltando-pasta');
      const id = ev.dataTransfer.getData(tipo);
      if (!id) return;
      ev.preventDefault();
      ev.stopPropagation();
      onde(ev, id);
    });
  }

  function alternarGrupo(gr) {
    gr.aberto = gr.aberto === false;
    vscode.postMessage({ t: 'grupo', canteiro: gr.id, aberto: gr.aberto });
    desenhar();
  }

  // Cabecalho do canteiro nos estilos de lista: seta, nome, quantas pastas e
  // + para abrir pasta nele. Duplo clique no nome renomeia o canteiro.
  function cabecalhoGrupo(gr) {
    const cab = document.createElement('div');
    cab.className = 'cab-grupo';
    cab.dataset.id = gr.id;
    const aberto = gr.aberto !== false;
    const seta = botao('seta', (aberto ? 'Recolher ' : 'Expandir ') + gr.nome, ICONE.seta);
    seta.classList.add('seta-pasta');
    seta.setAttribute('aria-expanded', String(aberto));
    seta.addEventListener('click', ev => {
      ev.stopPropagation();
      alternarGrupo(gr);
    });
    const ponto = document.createElement('span');
    ponto.className = 'ponto-aviso';
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = gr.nome;
    nome.title = 'Canteiro ' + gr.nome + '\nDuplo clique renomeia.';
    nome.addEventListener('dblclick', ev => {
      ev.stopPropagation();
      vscode.postMessage({ t: 'renomear', canteiro: gr.id });
    });
    const qtd = document.createElement('span');
    qtd.className = 'qtd';
    qtd.textContent = guiasDoGrupo(gr).length;
    qtd.title = 'Pastas neste canteiro';
    const mais = botao('pasta', 'Abrir pasta no canteiro ' + gr.nome, ICONE.mais);
    mais.addEventListener('click', ev => {
      ev.stopPropagation();
      vscode.postMessage({ t: 'escolherPasta', canteiro: gr.id });
    });
    // Tira o canteiro desta aba; ele volta pelo "Abrir canteiro".
    const x = botao('fechar', 'Tirar o canteiro ' + gr.nome + ' desta lista', ICONE.fechar);
    x.addEventListener('click', ev => {
      ev.stopPropagation();
      confirmarNoBotao(x, 'tirar?', () => vscode.postMessage({ t: 'tirarDaLista', canteiro: gr.id }));
    });
    cab.append(seta, ponto, nome, qtd, mais, x);
    cab.addEventListener('click', ev => { if (ev.target === cab) alternarGrupo(gr); });
    cab.title = 'Arraste para mudar a ordem dos canteiros.\nSolte uma pasta ou uma sessão aqui para mover para ' + gr.nome + '.';
    aceitarSolto(cab, TIPO_GUIA, (_ev, id) => moverGuia(id, gr, null));
    aceitarSolto(cab, TIPO_SESSAO, (_ev, id) => transferirSessao(id, { canteiro: gr.id }));
    // Arrastar o canteiro muda a ordem: solta antes ou depois do alvo.
    cab.draggable = true;
    cab.addEventListener('dragstart', ev => {
      ev.dataTransfer.setData(TIPO_GRUPO, gr.id);
      ev.dataTransfer.effectAllowed = 'move';
      cab.classList.add('arrastada');
    });
    cab.addEventListener('dragend', () => {
      cab.classList.remove('arrastada');
      document.querySelectorAll('.cab-grupo').forEach(x => x.classList.remove('antes', 'depois'));
    });
    const antesDe = ev => {
      const r = cab.getBoundingClientRect();
      return ev.clientY < r.top + r.height / 2;
    };
    cab.addEventListener('dragover', ev => {
      if (!ev.dataTransfer.types.includes(TIPO_GRUPO)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      cab.classList.toggle('antes', antesDe(ev));
      cab.classList.toggle('depois', !antesDe(ev));
    });
    cab.addEventListener('dragleave', () => cab.classList.remove('antes', 'depois'));
    cab.addEventListener('drop', ev => {
      const id = ev.dataTransfer.getData(TIPO_GRUPO);
      cab.classList.remove('antes', 'depois');
      if (!id || id === gr.id) return;
      ev.preventDefault();
      const movido = grupos.find(x => x.id === id);
      if (!movido) return;
      grupos = grupos.filter(x => x !== movido);
      grupos.splice(grupos.indexOf(gr) + (antesDe(ev) ? 0 : 1), 0, movido);
      vscode.postMessage({ t: 'ordemCanteiros', ids: grupos.map(x => x.id) });
      desenhar();
    });
    return cab;
  }

  function botaoNovaPasta() {
    const mais = document.createElement('button');
    mais.className = 'nova-guia';
    mais.title = 'Nova guia com pasta';
    mais.setAttribute('aria-label', mais.title);
    mais.textContent = '+';
    mais.addEventListener('click', () => vscode.postMessage({ t: 'escolherPasta' }));
    return mais;
  }

  function elementoGuia(g) {
    // Na lateral a ordem e de cima para baixo.
    const vertical = estilo === 'lateral';
    const antesDe = (b, ev) => {
      const r = b.getBoundingClientRect();
      return vertical ? ev.clientY < r.top + r.height / 2 : ev.clientX < r.left + r.width / 2;
    };
    const b = document.createElement('div');
    b.className = 'guia';
    b.dataset.id = g.id;
    b.setAttribute('role', 'tab');
    b.tabIndex = 0;
    b.setAttribute('aria-selected', g.id === guiaAtiva ? 'true' : 'false');
    b.title = g.pasta + '\nDuplo clique no nome renomeia. Arraste para mudar a ordem.';
    b.draggable = true;
    b.addEventListener('dragstart', ev => {
      ev.dataTransfer.setData(TIPO_GUIA, g.id);
      ev.dataTransfer.effectAllowed = 'move';
      b.classList.add('arrastada');
      guiaDaqui = g.id;
    });
    b.addEventListener('dragend', () => {
      b.classList.remove('arrastada');
      guiaDaqui = null;
      elGuias.querySelectorAll('.guia').forEach(x => x.classList.remove('antes', 'depois'));
    });
    b.addEventListener('dragover', ev => {
      if (!ev.dataTransfer.types.includes(TIPO_GUIA)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      const antes = antesDe(b, ev);
      b.classList.toggle('antes', antes);
      b.classList.toggle('depois', !antes);
    });
    b.addEventListener('dragleave', () => b.classList.remove('antes', 'depois'));
    b.addEventListener('drop', ev => {
      const arrastada = ev.dataTransfer.getData(TIPO_GUIA);
      b.classList.remove('antes', 'depois');
      if (!arrastada) return;
      ev.preventDefault();
      if (grupos) return moverGuia(arrastada, grupoDe(g), g, antesDe(b, ev));   // pode mudar de canteiro
      // Pasta vinda da barra de outro canteiro (abas lado a lado): quem move e
      // o host, que e o unico a ver os dois estados. Esta aba so diz onde caiu.
      if (!guias.some(x => x.id === arrastada)) {
        vscode.postMessage({ t: 'receberGuia', guia: arrastada, alvo: g.id, antes: antesDe(b, ev) });
        return;
      }
      guias = Arvore.reordenar(guias, arrastada, g.id, antesDe(b, ev));
      salvar();
      desenhar();
    });

    aceitarSolto(b, TIPO_SESSAO, (_ev, id) => transferirSessao(id, { guia: g.id }));

    const ponto = document.createElement('span');
    ponto.className = 'ponto-aviso';
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = g.nome;
    nome.addEventListener('dblclick', ev => {
      ev.stopPropagation();
      renomearGuia(g, nome);
    });
    nome.addEventListener('click', ev => { if (nome.classList.contains('editando')) ev.stopPropagation(); });
    const qtd = document.createElement('span');
    qtd.className = 'qtd';
    qtd.textContent = Arvore.sessoes(g.raiz).length;
    const x = document.createElement('button');
    x.className = 'fechar-guia';
    x.title = 'Fechar guia e todas as sessões dela';
    x.setAttribute('aria-label', x.title);
    x.innerHTML = ICONE.fechar;
    x.addEventListener('click', ev => {
      ev.stopPropagation();
      confirmarNoBotao(x, 'fechar?', () => fecharGuia(g.id));
    });

    b.append(ponto, nome, qtd, x);
    const ativar = () => {
      if (guiaAtiva === g.id) return;
      guiaAtiva = g.id;
      sessaoAtiva = Arvore.primeira(g.raiz).id;
      desenhar();
    };
    b.addEventListener('click', ativar);
    b.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') ativar(); });
    // Cada canteiro e uma aba do VS Code. Com as duas a vista (editor
    // dividido) o arrasto atravessa de uma barra para a outra; com a de
    // destino escondida atras de outra aba, so pelo clique direito.
    if (!grupos) {
      b.title += '\nArraste para a barra de outro canteiro à vista, ou clique direito para escolher.';
      b.addEventListener('contextmenu', ev => {
        ev.preventDefault();
        vscode.postMessage({ t: 'moverGuia', guia: g.id });
      });
    }
    return b;
  }

  function desenharGuias() {
    // Balão de outra pasta, ou de outro estilo, não tem mais a que se referir.
    if (balao && (estilo !== 'guias' || balao.guia !== guiaAtiva)) fecharBalaoContexto();
    elGuias.replaceChildren();
    if (estilo === 'guias') {
      elGuias.setAttribute('role', 'tablist');
      guias.forEach(g => elGuias.appendChild(elementoGuia(g)));
      const sobra = document.createElement('span');
      sobra.className = 'sobra';
      // O canto gruda na direita: com muitas pastas a barra rola, e o contexto
      // e o seletor de estilo continuam a vista.
      const canto = document.createElement('div');
      canto.className = 'canto-guias';
      const ctx = botaoContextoGuias();
      if (ctx) canto.appendChild(ctx);
      canto.appendChild(seletorEstilo());
      elGuias.append(botaoNovaPasta(), sobra, canto);
      return;
    }
    elGuias.removeAttribute('role');
    const topo = document.createElement('div');
    topo.className = 'topo-guias';
    const titulo = document.createElement('span');
    titulo.className = 'titulo-guias';
    titulo.textContent = grupos ? 'Canteiros' : 'Pastas';
    const expandir = botao('expandir', 'Expandir tudo', ICONE.expandir);
    expandir.addEventListener('click', () => todasAsPastas(true));
    const recolher = botao('recolher', 'Recolher tudo', ICONE.recolher);
    recolher.addEventListener('click', () => todasAsPastas(false));
    let novo = botaoNovaPasta();
    if (grupos) {
      novo = botao('canteiro', 'Novo canteiro', ICONE.mais);
      novo.addEventListener('click', () => vscode.postMessage({ t: 'novoCanteiro' }));
    }
    topo.append(titulo, seletorEstilo(), expandir, recolher, novo);
    elGuias.appendChild(topo);
    if (estilo === 'empilhado') return;

    const rec = recentes();
    if (rec.length) {
      const titulo = document.createElement('div');
      titulo.className = 'titulo-recentes';
      titulo.textContent = 'Recentes';
      const itens = document.createElement('div');
      itens.className = 'lista-sessoes recentes';
      rec.forEach(({ g, s }) => {
        const b = itemSessao(g, s);
        if (s.nome) {
          const pasta = document.createElement('span');
          pasta.className = 'pasta-rec';
          pasta.textContent = g.nome;
          b.appendChild(pasta);
        }
        itens.appendChild(b);
      });
      elGuias.append(titulo, itens);
    }


    // Sessao parada sai da pasta e vai para Paradas, no pe. Pasta que fica
    // sem nada (nem semente) sai junto; a que esta na tela fica.
    const paradas = [];
    const separar = g => {
      const ativas = Arvore.sessoes(g.raiz).filter(s => {
        const d = s.id === sessaoAtiva ? 0 : diasParada(s);
        if (d) paradas.push({ g, s, d });
        return !d;
      });
      return { g, ativas, sem: sementesDe(g), fica: ativas.length > 0 || sementesDe(g).length > 0 || g.id === guiaAtiva };
    };
    const pastas = lista => lista.forEach(({ g, ativas, sem, fica }) => {
      if (!fica) return;
      const b = elementoGuia(g);
      b.prepend(setaPasta(g));
      b.querySelector('.qtd').textContent = ativas.length;
      b.insertBefore(botaoSemente(g), b.querySelector('.fechar-guia'));
      elGuias.appendChild(b);
      if (g.aberta === false) return;
      const itens = document.createElement('div');
      itens.className = 'lista-sessoes';
      if (campoSemente && campoSemente.guia === g.id) itens.appendChild(campoDeSemente(g));
      ativas.forEach(s => itens.appendChild(itemSessao(g, s, true)));
      sem.forEach(x => itens.appendChild(linhaSemente(g, x)));
      desenharContexto(g, itens);
      aceitarSolto(itens, TIPO_SESSAO, (_ev, id) => transferirSessao(id, { guia: g.id }));
      elGuias.appendChild(itens);
    });
    if (!grupos) pastas(guias.map(separar));
    else grupos.forEach(gr => {
      const lista = guiasDoGrupo(gr).map(separar);
      if (lista.length && !lista.some(x => x.fica)) return;   // canteiro so de paradas
      const cab = cabecalhoGrupo(gr);
      cab.querySelector('.qtd').textContent = lista.filter(x => x.fica).length;
      elGuias.appendChild(cab);
      if (gr.aberto !== false) pastas(lista);
    });
    desenharParadas(paradas);
  }

  // ---------- arquivos de contexto (lateral e balão do estilo guias) ----------

  function haQuanto(quando) {
    const min = Math.floor((Date.now() - quando) / 60000);
    if (min < 1) return 'agora';
    if (min < 60) return 'há ' + min + ' min';
    if (min < 1440) return 'há ' + Math.floor(min / 60) + ' h';
    if (min < 10080) return 'há ' + Math.floor(min / 1440) + ' d';
    return new Date(quando).toLocaleDateString('pt-BR');
  }

  const contextoDaPasta = g => contexto.pastas[g.pasta] || { regras: [], notas: [] };

  function novosDoContexto(g) {
    const { regras, notas } = contextoDaPasta(g);
    return [...regras, ...notas].filter(x => x.novo).length;
  }

  const TITULO_CONTEXTO = g => 'Arquivos que mudam como a IA funciona em ' + g.nome + ', e as notas criadas ou editadas';

  // A lista em si: as duas seções e o "marcar tudo como visto". A lateral põe
  // dentro da pasta; no estilo guias o mesmo corpo vai para o balão.
  function corpoContexto(g) {
    const { regras, notas } = contextoDaPasta(g);
    const lista = document.createElement('div');
    lista.className = 'contexto';
    const secao = (titulo, itens, vazio) => {
      const t = document.createElement('div');
      t.className = 'titulo-recentes';
      t.textContent = titulo;
      lista.appendChild(t);
      if (itens.length) return itens.forEach(x => lista.appendChild(itemContexto(x)));
      const v = document.createElement('div');
      v.className = 'contexto-vazio';
      v.textContent = contexto.pronto ? vazio : 'Procurando arquivos…';
      lista.appendChild(v);
    };
    if (novosDoContexto(g)) {
      const b = document.createElement('button');
      b.className = 'contexto-visto';
      b.textContent = 'Marcar tudo como visto';
      b.addEventListener('click', () => vscode.postMessage({ t: 'contextoVisto', pasta: g.pasta }));
      lista.appendChild(b);
    }
    secao('Muda como a IA age', regras, 'Nenhum arquivo de regras encontrado.');
    secao('Notas e documentos', notas, 'Nada criado ou editado ainda.');
    return lista;
  }

  function desenharContexto(g, itens) {
    const aberto = contextoAberto.has(g.id);
    const novos = novosDoContexto(g);
    const cab = document.createElement('button');
    cab.className = 'cab-contexto';
    cab.setAttribute('aria-expanded', String(aberto));
    cab.title = TITULO_CONTEXTO(g);
    const seta = document.createElement('span');
    seta.className = 'seta-pasta';
    seta.setAttribute('aria-expanded', String(aberto));
    seta.innerHTML = ICONE.seta;
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = 'Contexto da IA';
    cab.append(seta, nome);
    if (novos) {
      const n = document.createElement('span');
      n.className = 'qtd novos';
      n.textContent = novos + (novos === 1 ? ' novidade' : ' novidades');
      cab.appendChild(n);
    }
    cab.addEventListener('click', () => {
      if (aberto) contextoAberto.delete(g.id);
      else contextoAberto.add(g.id);
      desenharGuias();
      desenharAvisos();
    });
    itens.appendChild(cab);
    if (aberto) itens.appendChild(corpoContexto(g));
  }

  // ---------- contexto no estilo guias: botão na barra e balão ----------

  // No estilo guias não há lista de pasta onde pendurar a seção: o contexto da
  // pasta da guia ativa vira este botão, e a mesma lista abre num balão solto.
  let balao = null;   // { el, guia, botao }

  function fecharBalaoContexto() {
    if (!balao) return;
    balao.el.remove();
    if (balao.botao.isConnected) balao.botao.setAttribute('aria-expanded', 'false');
    balao = null;
  }

  function pintarBotaoContexto(b, g) {
    const novos = novosDoContexto(g);
    const qtd = b.querySelector('.qtd');
    qtd.textContent = novos ? String(novos) : '';
    qtd.hidden = !novos;
    b.title = TITULO_CONTEXTO(g) + (novos ? '\n' + novos + (novos === 1 ? ' novidade' : ' novidades') : '');
  }

  function botaoContextoGuias() {
    const g = guias.find(x => x.id === guiaAtiva);
    if (!g) return null;
    const b = document.createElement('button');
    b.className = 'aba-contexto';
    b.setAttribute('aria-haspopup', 'dialog');
    b.setAttribute('aria-expanded', String(!!balao && balao.guia === g.id));
    const ic = document.createElement('span');
    ic.className = 'ic';
    ic.innerHTML = ICONE.contexto;
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = 'Contexto da IA';
    const qtd = document.createElement('span');
    qtd.className = 'qtd novos';
    b.append(ic, nome, qtd);
    pintarBotaoContexto(b, g);
    // Redesenho da barra troca o botão: o balão aberto passa a apontar para o novo.
    if (balao && balao.guia === g.id) balao.botao = b;
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      const eraEste = balao && balao.guia === g.id;
      fecharBalaoContexto();
      if (!eraEste) abrirBalaoContexto(b, g);
    });
    return b;
  }

  function abrirBalaoContexto(b, g) {
    const el = document.createElement('div');
    el.className = 'menu balao-contexto';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Contexto da IA em ' + g.nome);
    balao = { el, guia: g.id, botao: b };
    pintarBalaoContexto();
    document.body.appendChild(el);
    b.setAttribute('aria-expanded', 'true');
    // A barra de guias corta o que vaza; o balão fica solto, embaixo do botão.
    const r = b.getBoundingClientRect();
    el.style.top = (r.bottom + 4) + 'px';
    el.style.left = Math.max(4, Math.min(r.left, window.innerWidth - el.offsetWidth - 4)) + 'px';
  }

  // Chegou contexto novo: refaz o corpo sem perder onde a rolagem estava.
  function pintarBalaoContexto() {
    if (!balao) return;
    const g = guias.find(x => x.id === balao.guia);
    if (!g) return fecharBalaoContexto();
    const rolagem = balao.el.scrollTop;
    const t = document.createElement('div');
    t.className = 'menu-titulo';
    t.textContent = 'Contexto da IA · ' + g.nome;
    balao.el.replaceChildren(t, corpoContexto(g));
    balao.el.scrollTop = rolagem;
  }

  // Sem redesenhar a barra toda: trocar as guias no meio de um arraste as perderia.
  function atualizarContextoGuias() {
    const b = elGuias.querySelector('.aba-contexto');
    const g = guias.find(x => x.id === guiaAtiva);
    if (b && g) pintarBotaoContexto(b, g);
    pintarBalaoContexto();
  }

  function itemContexto(x) {
    const el = document.createElement('div');
    el.className = 'item-contexto' + (x.novo ? ' novo' : '') + (x.acao === 'apagado' ? ' apagado' : '');
    const abre = document.createElement('button');
    abre.className = 'abre';
    abre.title = x.lote ? 'Abrir a pasta' : x.caminho;
    const n = document.createElement('span');
    n.className = 'nome';
    n.textContent = x.nome;
    const d = document.createElement('span');
    d.className = 'bil';
    const acao = x.lote ? '' : x.acao;
    d.textContent = [x.onde, (acao ? acao + ' ' : '') + haQuanto(x.quando)].join(' · ');
    abre.append(n, d);
    const pedir = como => vscode.postMessage({ t: 'contextoAbrir', caminho: x.caminho, como });
    abre.addEventListener('click', () => pedir(''));
    el.appendChild(abre);
    const extra = (como, titulo, icone) => {
      const b = botao(como, titulo, icone);
      b.addEventListener('click', () => pedir(como));
      el.appendChild(b);
    };
    if (x.mudou) extra('mudou', 'Ver o que mudou', ICONE.mudou);
    if (x.obsidian) extra('obsidian', 'Abrir no Obsidian', ICONE.obsidian);
    if (!x.lote && x.acao !== 'apagado') extra('editar', 'Editar o texto', ICONE.renomear);
    return el;
  }

  // ---------- Paradas e sementes na lateral ----------

  function desenharParadas(paradas) {
    if (!paradas.length && !caderno.length) return;
    const cab = document.createElement('button');
    cab.className = 'cab-paradas';
    cab.setAttribute('aria-expanded', String(paradasAberta));
    cab.title = 'Conversas sem pedido seu há ' + paradaDias + ' dias ou mais, e as que você colheu.\nClique numa delas para retomar.';
    const seta = document.createElement('span');
    seta.className = 'seta-pasta';
    seta.setAttribute('aria-expanded', String(paradasAberta));
    seta.innerHTML = ICONE.seta;
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = 'Paradas';
    const qtd = document.createElement('span');
    qtd.className = 'qtd';
    qtd.textContent = paradas.length;
    // A colheita da semana fica a vista: e o que voce terminou.
    const semana = document.createElement('span');
    semana.className = 'semana';
    semana.innerHTML = ICONE.colher;
    semana.append(colhidasNaSemana() + ' na semana');
    semana.title = 'Conversas colhidas desde segunda-feira';
    cab.append(seta, nome, qtd, semana);
    cab.addEventListener('click', () => {
      paradasAberta = !paradasAberta;
      desenharGuias();
      desenharAvisos();
    });
    elGuias.appendChild(cab);
    if (!paradasAberta) return;
    const lista = document.createElement('div');
    lista.className = 'lista-sessoes paradas';
    paradas.sort((a, b) => b.d - a.d).forEach(({ g, s, d }) => lista.appendChild(
      itemParado(d + ' d', rotuloSessao(s), g.nome, 'Retomar: volta para a barra', () => retomarParada(g, s))));
    if (caderno.length) {
      const t = document.createElement('div');
      t.className = 'titulo-recentes';
      t.textContent = 'Colhidas';
      lista.appendChild(t);
      // ponytail: mostra as 30 mais recentes; o caderno guarda 300.
      caderno.slice().reverse().slice(0, 30).forEach(r => lista.appendChild(itemParado(
        new Date(r.quando).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
        r.nome, r.guia || nomeDe(r.pasta), 'Retomar: abre esta conversa de novo', () => retomarColhida(r))));
    }
    elGuias.appendChild(lista);
  }

  function itemParado(quando, nome, pasta, titulo, acao) {
    const b = document.createElement('button');
    b.className = 'item-sessao item-parado';
    b.title = titulo;
    const q = document.createElement('span');
    q.className = 'quando';
    q.textContent = quando;
    const n = document.createElement('span');
    n.className = 'nome';
    n.textContent = nome;
    const p = document.createElement('span');
    p.className = 'pasta-rec';
    p.textContent = pasta;
    b.append(q, n, p);
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      acao();
    });
    return b;
  }

  function botaoSemente(g) {
    const b = botao('semente', 'Anotar uma tarefa nesta pasta sem abrir conversa', ICONE.broto);
    b.classList.add('botao-semente');
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      campoSemente = { guia: g.id, texto: '' };
      g.aberta = true;
      desenharGuias();
      desenharAvisos();
    });
    return b;
  }

  // Campo da semente: Enter guarda, Esc desiste. O microfone do Canteiro
  // tambem escreve aqui. Redesenhar a lateral recria o campo com o texto.
  function campoDeSemente(g) {
    const linha = document.createElement('div');
    linha.className = 'campo-semente editando';
    const campo = document.createElement('input');
    campo.className = 'campo-nome';
    campo.value = campoSemente.texto;
    campo.placeholder = 'Anote a tarefa e aperte Enter';
    campo.setAttribute('aria-label', 'Nova semente em ' + g.nome);
    const mic = botao('ditar', 'Ditar a semente pelo microfone', ICONE.ditar);
    mic.classList.add('mic-semente');
    mic.classList.toggle('ligado', ditandoEm === 'campo');
    mic.addEventListener('mousedown', ev => ev.preventDefault());   // nao tira o foco do campo
    mic.addEventListener('click', ev => {
      ev.stopPropagation();
      vscode.postMessage({ t: 'ditarCampo' });
      campo.focus();
    });
    const fechar = guardar => {
      if (!campoSemente) return;
      const texto = campo.value.trim();
      campoSemente = null;
      if (ditandoEm === 'campo') vscode.postMessage({ t: 'pararDitado' });
      if (guardar && texto) vscode.postMessage({ t: 'semente', pasta: g.pasta, texto });
      desenharGuias();
      desenharAvisos();
    };
    campo.addEventListener('input', () => { if (campoSemente) campoSemente.texto = campo.value; });
    campo.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); fechar(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); fechar(false); }
    });
    campo.addEventListener('blur', () => setTimeout(() => {
      if (campo.isConnected && document.activeElement !== campo) fechar(true);
    }, 150));
    campo.addEventListener('mousedown', ev => ev.stopPropagation());
    campo.addEventListener('click', ev => ev.stopPropagation());
    linha.append(campo, mic);
    requestAnimationFrame(() => {
      if (!campo.isConnected) return;
      campo.focus();
      campo.setSelectionRange(campo.value.length, campo.value.length);
    });
    return linha;
  }

  function linhaSemente(g, x) {
    const el = document.createElement('div');
    el.className = 'item-semente';
    el.title = x.texto + '\nAnotada em ' + new Date(x.quando).toLocaleDateString('pt-BR');
    const ic = document.createElement('span');
    ic.className = 'broto';
    ic.innerHTML = ICONE.broto;
    const t = document.createElement('span');
    t.className = 'nome';
    t.textContent = x.texto;
    const plantarB = document.createElement('button');
    plantarB.className = 'plantar';
    plantarB.textContent = 'Plantar';
    plantarB.title = 'Abre uma conversa nesta pasta com este texto como primeiro pedido';
    plantarB.addEventListener('click', ev => {
      ev.stopPropagation();
      plantar(g, x);
    });
    const fora = botao('fora', 'Jogar fora esta semente', ICONE.fechar);
    fora.addEventListener('click', ev => {
      ev.stopPropagation();
      confirmarNoBotao(fora, 'jogar?', () => vscode.postMessage({ t: 'semente', pasta: g.pasta, remover: x.id }));
    });
    el.append(ic, t, plantarB, fora);
    return el;
  }

  function desenharVazio() {
    const v = document.createElement('div');
    v.className = 'vazio';
    // Canteiro sem pasta nenhuma: a barra quase nao tem onde mirar, e este
    // vazio e o alvo grande para a pasta que vem arrastada da outra aba.
    aceitarGuiaDeOutraAba(v);
    const p = document.createElement('p');
    p.textContent = 'Nenhuma pasta neste canteiro.';
    v.appendChild(p);
    const b = document.createElement('button');
    b.className = 'primario';
    b.textContent = 'Abrir uma pasta';
    b.addEventListener('click', () => vscode.postMessage({ t: 'escolherPasta' }));
    v.appendChild(b);
    return v;
  }

  function desenhar() {
    desenharGuias();
    const vazio = elPalco.querySelector('.vazio');
    if (vazio) vazio.remove();
    // Palcos voltam para o palco antes de os grupos do empilhado sairem; senao
    // saem junto com eles.
    palcos.forEach(p => elPalco.appendChild(p));
    elPalco.querySelectorAll('.grupo').forEach(el => el.remove());
    // Guia escondida segue rodando. Guia sem palco ainda (recem-restaurada)
    // so desenha quando aparece.
    guias.forEach(g => {
      const p = palcos.get(g.id);
      if (estilo === 'empilhado' || g.id === guiaAtiva) desenharPalco(g);
      else if (p) p.hidden = true;
    });
    // No empilhado a ordem na tela e a ordem das guias, dentro do canteiro.
    if (estilo === 'empilhado') {
      if (!grupos) guias.forEach(g => elPalco.appendChild(palcos.get(g.id)));
      else grupos.forEach(gr => {
        const el = document.createElement('div');
        el.className = 'grupo' + (gr.aberto === false ? ' recolhido' : '');
        const corpo = document.createElement('div');
        corpo.className = 'grupo-corpo';
        guiasDoGrupo(gr).forEach(g => corpo.appendChild(palcos.get(g.id)));
        el.append(cabecalhoGrupo(gr), corpo);
        elPalco.appendChild(el);
      });
      ajustarVisiveis();
    }
    const semNada = grupos ? !grupos.length : !guias.length;
    if (semNada || (estilo !== 'empilhado' && !guiaDe(guiaAtiva))) elPalco.appendChild(desenharVazio());
    desenharAvisos();
  }

  // ---------- estado salvo ----------

  // O host ja migrou o formato antigo; aqui so entra guia com arvore valida.
  function carregar(lista, ativa) {
    // O terminal aberto guarda o no da sessao dele: o estado novo atualiza esse
    // no em vez de trocar, senao nome e modelo mudariam num no ja solto.
    const antigas = new Map(guias.flatMap(g => Arvore.sessoes(g.raiz)).map(s => [s.id, s]));
    const mesmoNo = no => {
      if (no.tipo === 'sessao') return antigas.has(no.id) ? Object.assign(antigas.get(no.id), no) : no;
      no.filhos = no.filhos.map(mesmoNo);
      return no;
    };
    guias = (Array.isArray(lista) ? lista : [])
      .filter(g => g && typeof g.id === 'string' && typeof g.pasta === 'string' && Arvore.valida(g.raiz));
    guias.forEach(g => { g.raiz = mesmoNo(g.raiz); });
    guias.forEach(g => Arvore.sessoes(g.raiz).forEach(s => restauradas.add(s.id)));
    // Estado novo sem a guia (canteiro apagado): o painel dela sai da tela.
    const vivas = new Set(guias.flatMap(g => Arvore.sessoes(g.raiz).map(s => s.id)));
    [...terms.keys()].forEach(id => { if (!vivas.has(id)) destruirTerm(id); });
    palcos.forEach((p, id) => { if (!guiaDe(id)) { p.remove(); palcos.delete(id); } });
    const g = guias.find(x => x.id === ativa) || guias[0] || null;
    guiaAtiva = g ? g.id : null;
    sessaoAtiva = g ? Arvore.primeira(g.raiz).id : null;
  }

  // ---------- mensagens do host ----------

  window.addEventListener('message', ev => {
    const msg = ev.data;
    switch (msg.t) {
      case 'copiaDeAntes': {
        const reg = terms.get(msg.id);
        if (reg && reg.chegouCopia) reg.chegouCopia(msg.texto);
        break;
      }
      case 'estado': {
        if (Array.isArray(msg.modelos)) MODELOS = msg.modelos;
        BUILD_WINDOWS = msg.buildWindows || 0;
        somLigado = msg.som !== false;
        paradaDias = msg.paradaDias || 7;
        canteiroId = msg.canteiroId;
        estilo = msg.estilo || 'guias';
        grupos = Array.isArray(msg.canteiros) ? msg.canteiros : null;
        document.body.dataset.estilo = estilo;
        if (msg.larguraLateral && !alca.classList.contains('arrastando')) aplicarLargura(msg.larguraLateral);
        // Guardado para o VS Code devolver na hora de restaurar a aba.
        vscode.setState({ canteiroId });
        versaoEstado = msg.v;
        // manter: so entrou ou saiu uma sessao; a vista fica onde voce estava.
        const vista = msg.manter && { guia: guiaAtiva, sessao: sessaoAtiva };
        carregar(msg.guias, vista && msg.guias.some(g => g.id === vista.guia) ? vista.guia : msg.guiaAtiva);
        if (vista && vista.sessao && guiaDaSessao(vista.sessao) && guiaDaSessao(vista.sessao).id === guiaAtiva) sessaoAtiva = vista.sessao;
        // Janela flutuante nao sobrevive ao reload: a sessao dela volta ao painel.
        guias.forEach(g => Arvore.sessoes(g.raiz).forEach(s => {
          if (s.flutuando && !(msg.pips || []).includes(s.id)) delete s.flutuando;
        }));
        sessaoDaqui = null;
        desenhar();
        break;
      }
      case 'imagem':
        if (Array.isArray(msg.imagens) && msg.imagens.length) janelaImagens(msg.imagens);
        break;
      case 'estadoSessao': {
        reais.set(msg.id, { modelo: msg.modelo, nomeModelo: msg.nomeModelo, esforco: msg.esforco });
        const reg = terms.get(msg.id);
        if (reg) {
          reg.trocando = false;
          clearTimeout(reg.esperaTroca);
          reg.atualizarPilula();
        }
        break;
      }
      case 'evento': {
        // O claude disse a qual conversa este painel pertence: guarda, para
        // ele voltar exatamente para ela no proximo reload.
        const g = guiaDaSessao(msg.id);
        const s = g && Arvore.achar(g.raiz, msg.id).no;
        if (s && msg.conversa && s.conversa !== msg.conversa) {
          s.conversa = msg.conversa;
          s.transcrito = msg.transcrito || '';
          salvar();
        }
        // O claude da semente subiu; o host ja tem o pedido para digitar.
        if (s && msg.tipo === 'inicio' && s.pedido) {
          delete s.pedido;
          salvar();
        }
        // /clear: o claude leva o titulo da conversa velha para a nova. O
        // painel volta ao nome da pasta e ignora esse titulo herdado.
        if (s && msg.tipo === 'inicio' && msg.origem === 'clear' && s.nome) {
          s.nomeAntigo = semSinal(s.nome);
          s.nome = '';
          salvar();
          atualizarNome(s);
        }
        if (msg.tipo !== 'inicio') receberEvento(msg.id, msg.tipo, msg.mensagem);
        break;
      }
      case 'numeros': {
        for (const g of guias) {
          for (const s of Arvore.sessoes(g.raiz)) {
            if (!msg.mapa[s.id]) continue;
            s.num = msg.mapa[s.id];
            document.querySelectorAll('.sessao[data-id="' + s.id + '"] .num, .item-sessao[data-id="' + s.id + '"] .num')
              .forEach(el => { el.textContent = '#' + s.num; });
          }
        }
        break;
      }
      case 'focarSessao': {
        const g = guiaDaSessao(msg.id);
        if (!g) break;
        // Recolhida no empilhado a sessao nem aparece: abre pasta e canteiro.
        g.aberta = true;
        const gr = grupoDe(g);
        if (gr && gr.aberto === false) {
          gr.aberto = true;
          vscode.postMessage({ t: 'grupo', canteiro: gr.id, aberto: true });
        }
        guiaAtiva = g.id;
        sessaoAtiva = msg.id;
        desenhar();
        requestAnimationFrame(() => focar(msg.id));
        break;
      }
      case 'segurada': {
        const reg = terms.get(msg.id);
        if (!reg) break;
        reg.segurada = true;
        reg.term.write('\x1b[33m[Canteiro segurou esta sessão: ' + msg.motivo + ']\x1b[0m\r\n'
          + '\x1b[33m[' + (msg.cheio ? 'clique aqui para escolher qual sessão parada fechar'
            : 'clique aqui para abrir') + ']\x1b[0m\r\n');
        break;
      }
      case 'dados': {
        const reg = terms.get(msg.id);
        if (reg) reg.term.write(msg.dados);
        break;
      }
      // A conversa nao pode ser retomada e o painel vai subir de novo limpo:
      // apaga a mensagem de erro para voce nem ver.
      case 'limpar': {
        const reg = terms.get(msg.id);
        if (reg) reg.term.reset();
        break;
      }
      // O servidor de sessoes caiu: sobe de novo retomando a conversa, igual
      // ao que o reload fazia.
      case 'caiu': {
        const g = guiaDaSessao(msg.id);
        const reg = terms.get(msg.id);
        if (!g || !reg || !reg.aberto) break;
        const s = Arvore.achar(g.raiz, msg.id).no;
        reg.term.reset();
        reg.term.write('\x1b[2m[servidor de sessões caiu — retomando a conversa]\x1b[0m\r\n');
        pedirProcesso(s, reg, !!s.conversa);
        break;
      }
      // Parada demais, o servidor fechou o claude: volta no clique, como a segurada.
      case 'dormiu': {
        const reg = terms.get(msg.id);
        if (!reg) break;
        reg.segurada = true;
        reg.term.write('\r\n\x1b[2m[sessão dormiu: ' + msg.minutos + ' min parada, para não pesar a máquina]\x1b[0m\r\n'
          + '\x1b[33m[clique aqui para retomar a conversa]\x1b[0m\r\n');
        const g = guiaDaSessao(msg.id);
        if (g) atualizarBilhete(Arvore.achar(g.raiz, msg.id).no);   // nao esta mais trabalhando
        break;
      }
      case 'saiu': {
        const reg = terms.get(msg.id);
        if (!reg) break;
        reg.vivo = false;
        reg.term.write('\r\n\x1b[2m[sessão encerrada — use o botão reiniciar]\x1b[0m\r\n');
        marcarEstado(msg.id);
        const g = guiaDaSessao(msg.id);
        if (g) atualizarBilhete(Arvore.achar(g.raiz, msg.id).no);
        break;
      }
      case 'pipFechou': {
        devolverSessao(msg.id);
        break;
      }
      // Canteiro escolhido na lista do clique direito.
      case 'levarSessao':
        transferirSessao(msg.id, { canteiro: msg.canteiro });
        break;
      case 'novaGuia':
        novaGuia(msg.pasta, msg.canteiro);
        break;
      case 'focar':
        focar(msg.id);
        break;
      case 'ditado':
        ditandoEm = msg.id || null;
        document.querySelectorAll('.acao[data-acao="ditar"]').forEach(b => {
          const el = b.closest('.sessao');
          b.classList.toggle('ligado', !!el && el.dataset.id === ditandoEm);
        });
        document.querySelectorAll('.mic-semente').forEach(b => b.classList.toggle('ligado', ditandoEm === 'campo'));
        break;
      // O ditado com o campo de semente aberto: a frase entra no campo.
      case 'ditadoCampo': {
        const campo = elGuias.querySelector('.campo-semente input');
        if (!campo || !campoSemente) break;
        campo.value = (campo.value ? campo.value.replace(/\s*$/, ' ') : '') + String(msg.texto || '').trim();
        campoSemente.texto = campo.value;
        break;
      }
      case 'resumo': {
        resumos.set(msg.id, { pedido: msg.pedido, fala: msg.fala, pergunta: msg.pergunta });
        const g = guiaDaSessao(msg.id);
        const s = g && Arvore.achar(g.raiz, msg.id).no;
        if (s) atualizarBilhete(s);
        break;
      }
      case 'contexto':
      case 'resumos':
      case 'colheita': {
        if (msg.t === 'contexto') contexto = msg;
        else if (msg.t === 'resumos') Object.entries(msg.mapa || {}).forEach(([id, r]) => resumos.set(id, r));
        else {
          caderno = Array.isArray(msg.caderno) ? msg.caderno : [];
          sementes = msg.sementes && typeof msg.sementes === 'object' ? msg.sementes : {};
        }
        // No estilo guias só o botão e o balão mudam: refazer a barra inteira
        // atrapalharia arraste de guia, fechar armado e a rolagem dela.
        if (msg.t === 'contexto' && estilo === 'guias') atualizarContextoGuias();
        redesenharLateral();
        break;
      }
      case 'colher':
        (msg.ids || []).forEach(colherSessao);
        break;
    }
  });

  // Ctrl+\ fora de um terminal (foco na barra) tambem divide.
  document.addEventListener('keydown', ev => {
    if (!ev.ctrlKey || (ev.key !== '\\' && ev.code !== 'Backslash')) return;
    if (!sessaoAtiva) return;
    ev.preventDefault();
    dividir(sessaoAtiva, ev.shiftKey ? 'coluna' : 'linha');
  });

  // Tema do VS Code mudou: o body troca de classe e os terminais repintam.
  new MutationObserver(() => {
    const tema = temaTerminal();
    terms.forEach(r => { r.term.options.theme = tema; });
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  vscode.postMessage({ t: 'pronto' });
})();
