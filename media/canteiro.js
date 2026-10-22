/* global acquireVsCodeApi, Terminal, FitAddon, Arvore */
(function () {
  const vscode = acquireVsCodeApi();
  const elGuias = document.getElementById('guias');
  const elPalco = document.getElementById('palco');

  let canteiroId = null;    // qual canteiro esta aba desenha
  let guias = [];           // [{ id, nome, pasta, raiz }]
  let guiaAtiva = null;     // id da guia visivel
  let sessaoAtiva = null;   // id da sessao com foco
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

  // ---------- utilidades ----------

  function salvar() {
    vscode.postMessage({ t: 'salvar', guias, guiaAtiva });
  }

  function nomeDe(pasta) {
    const partes = pasta.replace(/[\\/]+$/, '').split(/[\\/]/);
    return partes[partes.length - 1] || pasta;
  }

  function guiaDe(id) {
    return guias.find(g => g.id === id) || null;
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
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);

    const reg = { term, fit, host, aberto: false, vivo: true, cols: 0, rows: 0 };
    terms.set(sessao.id, reg);

    term.onData(dados => vscode.postMessage({ t: 'entrada', id: sessao.id, dados }));

    // O claude escreve o nome da conversa no titulo do terminal; e ele que
    // manda, porque e o nome que o /resume e as outras janelas enxergam.
    term.onTitleChange(titulo => {
      const nome = Arvore.nomeDeTitulo(titulo);
      if (!nome || sessao.nome === nome) return;
      sessao.nome = nome;
      salvar();
      atualizarNome(sessao);
    });

    term.attachCustomKeyEventHandler(ev => {
      if (ev.type !== 'keydown') return true;
      // Atalhos do Canteiro nao vao para o processo.
      if (ev.ctrlKey && (ev.key === '\\' || ev.code === 'Backslash')) {
        ev.preventDefault();
        dividir(sessao.id, ev.shiftKey ? 'coluna' : 'linha');
        return false;
      }
      // Ctrl+C com selecao copia; sem selecao vai como interrupcao normal.
      if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === 'c' && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        term.clearSelection();
        return false;
      }
      // Ctrl+V: deixa o navegador disparar o evento de colar no xterm.
      if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === 'v') return false;
      // Shift+Enter quebra linha: e o ESC+CR que o claude espera (o mesmo
      // que o /terminal-setup configura no terminal do VS Code).
      if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey && !ev.altKey) {
        vscode.postMessage({ t: 'entrada', id: sessao.id, dados: '\x1b\r' });
        return false;
      }
      return true;
    });

    host.addEventListener('mousedown', () => focar(sessao.id));
    ligarColagemESoltura(sessao, reg);
    reg.rodape = criarRodape(sessao, reg);
    return reg;
  }

  // ---------- colar imagem e soltar arquivo ----------

  // No Windows o claude cola imagem com Alt+V (ele mesmo le a area de
  // transferencia). Colagem sem texto = imagem: manda o Alt+V no lugar.
  function ligarColagemESoltura(sessao, reg) {
    reg.host.addEventListener('paste', ev => {
      const itens = ev.clipboardData ? [...ev.clipboardData.items] : [];
      const temTexto = itens.some(i => i.kind === 'string' && i.type === 'text/plain');
      if (temTexto) return; // texto segue o caminho normal do xterm
      ev.preventDefault();
      ev.stopPropagation();
      vscode.postMessage({ t: 'entrada', id: sessao.id, dados: '\x1bv' });
    }, true);

    const host = reg.host;
    host.addEventListener('dragover', ev => {
      if (ev.dataTransfer.types.includes(TIPO_SESSAO)) return; // painel sendo movido
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      host.classList.add('soltando');
    }, true);
    host.addEventListener('dragleave', () => host.classList.remove('soltando'), true);
    host.addEventListener('drop', async ev => {
      if (ev.dataTransfer.types.includes(TIPO_SESSAO)) return;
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

      // Vindo do Explorador do Windows: o webview nao ve o caminho, so o
      // conteudo. O host grava numa pasta temporaria e cola esse caminho.
      for (const arq of [...dt.files]) {
        if (arq.size > LIMITE_SOLTAR) {
          reg.term.write('\r\n\x1b[33m' + arq.name + ' passa de 25 MB, nao foi anexado.\x1b[0m\r\n');
          continue;
        }
        const base64 = paraBase64(new Uint8Array(await arq.arrayBuffer()));
        vscode.postMessage({ t: 'soltarArquivo', id: sessao.id, nome: arq.name, base64 });
      }
    }, true);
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
  });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') fecharMenu(); });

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

    el.appendChild(pil);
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
    const retomar = restauradas.delete(sessao.id) && !!sessao.conversa;
    vscode.postMessage({
      t: 'abrir', id: sessao.id, cwd: sessao.pasta, cols: reg.cols, rows: reg.rows,
      modelo: sessao.modelo, esforco: sessao.esforco,
      conversa: sessao.conversa || '', transcrito: sessao.transcrito || '', retomar,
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
      const g = guiaDe(guiaAtiva);
      if (!g) return;
      Arvore.sessoes(g.raiz).forEach(s => {
        garantirAberto(s);
        ajustar(s.id);
      });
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
  function focar(sessaoId, levarFoco = true) {
    if (sessaoAtiva !== sessaoId) {
      sessaoAtiva = sessaoId;
      document.querySelectorAll('.sessao').forEach(el => {
        el.classList.toggle('ativa', el.dataset.id === sessaoId);
      });
    }
    marcarVistas([sessaoId]);
    if (!levarFoco) return;
    const reg = terms.get(sessaoId);
    if (reg && reg.aberto) reg.term.focus();
  }

  // ---------- acoes ----------

  function novaGuia(pasta) {
    const s = Arvore.sessao(pasta);
    const g = { id: Arvore.novoId('g'), nome: nomeDe(pasta), pasta, raiz: s };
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
    return !!g && g.id === guiaAtiva && document.visibilityState === 'visible' && document.hasFocus();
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
    elGuias.querySelectorAll('.guia').forEach(el => {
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
    const g = guiaDe(guiaAtiva);
    if (g) marcarVistas(Arvore.sessoes(g.raiz).map(s => s.id));
  });

  // ---------- nome da sessao ----------

  const rotuloSessao = s => s.nome || nomeDe(s.pasta);

  // Redesenha so o rotulo da sessao. A guia nunca muda: e sempre a pasta.
  function atualizarNome(s) {
    const el = document.querySelector('.sessao[data-id="' + s.id + '"] .nome');
    if (!el || el.classList.contains('editando')) return;
    el.textContent = rotuloSessao(s);
    el.classList.toggle('herdado', !s.nome);
  }

  // O nome vira um campo ali mesmo: Enter salva, Esc desiste, vazio volta ao
  // nome da pasta. Sem dialogo, porque voce renomeia varias seguidas.
  function renomearSessao(s, elNome) {
    if (elNome.querySelector('input')) return;
    const campo = document.createElement('input');
    campo.className = 'campo-nome';
    campo.value = s.nome || '';
    campo.placeholder = nomeDe(s.pasta);
    campo.setAttribute('aria-label', 'Nome desta sessão');
    campo.title = 'Enter salva, Esc desiste, vazio volta ao nome da pasta';

    // Barra arrastavel impede selecionar texto dentro do campo.
    const barra = elNome.closest('.barra');
    if (barra) barra.draggable = false;

    let encerrado = false;
    const encerrar = guardar => {
      if (encerrado) return;
      encerrado = true;
      if (barra) barra.draggable = true;
      if (guardar) {
        const novo = campo.value.trim();
        const mudou = novo !== (s.nome || '');
        s.nome = novo;
        salvar();
        // /rename muda a conversa no claude, nao so o rotulo daqui: o nome
        // novo vale no /resume e em qualquer outra janela.
        if (mudou && novo) comando(s.id, '/rename ' + novo);
      }
      elNome.classList.remove('editando');
      elNome.textContent = rotuloSessao(s);
      elNome.classList.toggle('herdado', !s.nome);
      atualizarNome(s);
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
    flutuar: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="9" height="7" rx="1.2"/><rect x="5.5" y="6.5" width="9" height="7" rx="1.2"/></svg>',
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

  function desenharSessao(s) {
    const el = document.createElement('div');
    el.className = 'sessao' + (s.id === sessaoAtiva ? ' ativa' : '');
    el.dataset.id = s.id;

    el.addEventListener('dragover', ev => {
      if (!ev.dataTransfer.types.includes(TIPO_SESSAO)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      el.dataset.zona = zonaDeSoltura(el, ev);
    });
    el.addEventListener('dragleave', () => { delete el.dataset.zona; });
    el.addEventListener('drop', ev => {
      const arrastada = ev.dataTransfer.getData(TIPO_SESSAO);
      delete el.dataset.zona;
      if (!arrastada || arrastada === s.id) return;
      ev.preventDefault();
      ev.stopPropagation();
      const g = guiaDaSessao(s.id);
      if (!g || guiaDaSessao(arrastada) !== g) return; // so dentro da mesma guia
      g.raiz = Arvore.mover(g.raiz, arrastada, s.id, zonaDeSoltura(el, ev));
      salvar();
      desenharPalco(g);
    });

    const barra = document.createElement('div');
    barra.className = 'barra';
    barra.draggable = true;
    barra.addEventListener('dragstart', ev => {
      ev.dataTransfer.setData(TIPO_SESSAO, s.id);
      ev.dataTransfer.effectAllowed = 'move';
      el.classList.add('arrastada');
    });
    barra.addEventListener('dragend', () => {
      el.classList.remove('arrastada');
      document.querySelectorAll('.sessao[data-zona]').forEach(x => delete x.dataset.zona);
    });
    const nome = document.createElement('span');
    nome.className = 'nome';
    nome.textContent = rotuloSessao(s);
    nome.classList.toggle('herdado', !s.nome);
    nome.title = s.pasta + '\nDuplo clique renomeia esta sessão.'
      + '\nArraste a barra para mover o painel: borda divide, centro troca.';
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
    acoes.append(
      botao('renomear', 'Renomear esta sessão', ICONE.renomear),
      botao('flutuar', 'Janela flutuante só desta sessão', ICONE.flutuar),
      botao('lado', 'Dividir ao lado (Ctrl+\\)', ICONE.lado),
      botao('baixo', 'Dividir abaixo (Ctrl+Shift+\\)', ICONE.baixo),
      botao('reiniciar', 'Reiniciar sessão', ICONE.reiniciar),
      botao('fechar', 'Fechar sessão', ICONE.fechar)
    );
    acoes.addEventListener('click', ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      ev.stopPropagation();
      const a = b.dataset.acao;
      if (a === 'renomear') renomearSessao(s, nome);
      else if (a === 'flutuar') flutuarSessao(s.id);
      else if (a === 'lado') dividir(s.id, 'linha');
      else if (a === 'baixo') dividir(s.id, 'coluna');
      else if (a === 'reiniciar') confirmarNoBotao(b, 'reiniciar?', () => reiniciar(s.id));
      else if (a === 'fechar') confirmarNoBotao(b, 'fechar?', () => fecharSessao(s.id));
    });
    barra.append(nome, aviso, estado, acoes);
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

  function desenharPalco(g) {
    let p = palcos.get(g.id);
    if (!p) {
      p = document.createElement('div');
      p.className = 'palco-guia';
      palcos.set(g.id, p);
      elPalco.appendChild(p);
    }
    // Os hosts dos terminais sao reaproveitados: mover no DOM nao mata o xterm.
    p.replaceChildren(desenharNo(g.raiz));
    p.hidden = g.id !== guiaAtiva;
    if (!p.hidden) {
      if (document.hasFocus()) marcarVistas(Arvore.sessoes(g.raiz).map(s => s.id));
      desenharAvisos();
      ajustarVisiveis();
      if (sessaoAtiva) requestAnimationFrame(() => {
        const reg = terms.get(sessaoAtiva);
        if (reg && reg.aberto) reg.term.focus();
      });
    }
  }

  const TIPO_GUIA = 'application/x-canteiro-guia';
  const TIPO_SESSAO = 'application/x-canteiro-sessao';

  function desenharGuias() {
    elGuias.replaceChildren();
    guias.forEach(g => {
      const b = document.createElement('div');
      b.className = 'guia';
      b.dataset.id = g.id;
      b.setAttribute('role', 'tab');
      b.tabIndex = 0;
      b.setAttribute('aria-selected', g.id === guiaAtiva ? 'true' : 'false');
      b.title = g.pasta + '\nArraste para mudar a ordem.';
      b.draggable = true;
      b.addEventListener('dragstart', ev => {
        ev.dataTransfer.setData(TIPO_GUIA, g.id);
        ev.dataTransfer.effectAllowed = 'move';
        b.classList.add('arrastada');
      });
      b.addEventListener('dragend', () => {
        b.classList.remove('arrastada');
        elGuias.querySelectorAll('.guia').forEach(x => x.classList.remove('antes', 'depois'));
      });
      b.addEventListener('dragover', ev => {
        if (!ev.dataTransfer.types.includes(TIPO_GUIA)) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'move';
        const r = b.getBoundingClientRect();
        const antes = ev.clientX < r.left + r.width / 2;
        b.classList.toggle('antes', antes);
        b.classList.toggle('depois', !antes);
      });
      b.addEventListener('dragleave', () => b.classList.remove('antes', 'depois'));
      b.addEventListener('drop', ev => {
        const arrastada = ev.dataTransfer.getData(TIPO_GUIA);
        b.classList.remove('antes', 'depois');
        if (!arrastada) return;
        ev.preventDefault();
        const r = b.getBoundingClientRect();
        guias = Arvore.reordenar(guias, arrastada, g.id, ev.clientX < r.left + r.width / 2);
        salvar();
        desenharGuias();
        desenharAvisos();
      });

      const ponto = document.createElement('span');
      ponto.className = 'ponto-aviso';
      const nome = document.createElement('span');
      nome.className = 'nome';
      nome.textContent = g.nome;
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
      elGuias.appendChild(b);
    });

    const mais = document.createElement('button');
    mais.className = 'nova-guia';
    mais.title = 'Nova guia com pasta';
    mais.setAttribute('aria-label', mais.title);
    mais.textContent = '+';
    mais.addEventListener('click', () => vscode.postMessage({ t: 'escolherPasta' }));
    elGuias.appendChild(mais);
  }

  function desenharVazio() {
    const v = document.createElement('div');
    v.className = 'vazio';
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
    // Guia escondida segue rodando. Guia sem palco ainda (recem-restaurada)
    // so desenha quando e ativada.
    guias.forEach(g => {
      const p = palcos.get(g.id);
      if (g.id === guiaAtiva) desenharPalco(g);
      else if (p) p.hidden = true;
    });
    if (!guiaDe(guiaAtiva)) elPalco.appendChild(desenharVazio());
    desenharAvisos();
  }

  // ---------- estado salvo ----------

  // O host ja migrou o formato antigo; aqui so entra guia com arvore valida.
  function carregar(lista, ativa) {
    guias = (Array.isArray(lista) ? lista : [])
      .filter(g => g && typeof g.id === 'string' && typeof g.pasta === 'string' && Arvore.valida(g.raiz));
    guias.forEach(g => Arvore.sessoes(g.raiz).forEach(s => restauradas.add(s.id)));
    const g = guias.find(x => x.id === ativa) || guias[0] || null;
    guiaAtiva = g ? g.id : null;
    sessaoAtiva = g ? Arvore.primeira(g.raiz).id : null;
  }

  // ---------- mensagens do host ----------

  window.addEventListener('message', ev => {
    const msg = ev.data;
    switch (msg.t) {
      case 'estado': {
        if (Array.isArray(msg.modelos)) MODELOS = msg.modelos;
        somLigado = msg.som !== false;
        canteiroId = msg.canteiroId;
        // Guardado para o VS Code devolver na hora de restaurar a aba.
        vscode.setState({ canteiroId });
        carregar(msg.guias, msg.guiaAtiva);
        desenhar();
        break;
      }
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
        if (msg.tipo !== 'inicio') receberEvento(msg.id, msg.tipo, msg.mensagem);
        break;
      }
      case 'focarSessao': {
        const g = guiaDaSessao(msg.id);
        if (!g) break;
        guiaAtiva = g.id;
        sessaoAtiva = msg.id;
        desenhar();
        requestAnimationFrame(() => focar(msg.id));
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
      case 'saiu': {
        const reg = terms.get(msg.id);
        if (!reg) break;
        reg.vivo = false;
        reg.term.write('\r\n\x1b[2m[sessão encerrada — use o botão reiniciar]\x1b[0m\r\n');
        marcarEstado(msg.id);
        break;
      }
      case 'pipFechou': {
        devolverSessao(msg.id);
        break;
      }
      case 'novaGuia':
        novaGuia(msg.pasta);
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
