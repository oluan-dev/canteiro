const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cp = require('child_process');
const {
  LISTA_MODELOS, linhaDeComando, settingsDoRelator, escolherPorta,
  caminhosParaColar, nomeSeguro, migrarEstado, nomeLivre, salvoMaisNovo,
  recusouRetomar, rodandoAoFundo, canteirosParaReabrir, acharPorAlvo,
} = require('./lib');
const Arvore = require('./media/arvore.js');
const Pip = require('./pip.js');
const Cliente = require('./cliente.js');

const TIPO_PAINEL = 'canteiro';
const CHAVE_ESTADO = 'canteiro.canteiros';
// Quanto da saida de cada sessao guardamos para redesenhar o terminal se o
// webview for recriado. ponytail: corte por caracteres, nao por linhas.
const MAX_BUFFER = 400_000;
const LIMITE_SOLTAR = 25 * 1024 * 1024;

// Cada canteiro e uma aba do editor. O estado de todos mora em workspaceState;
// abas abertas ficam aqui, indexadas pelo id do canteiro.
let canteiros = [];                 // [{ id, nome, guias, guiaAtiva }]
const abas = new Map();             // canteiroId -> { painel, pronto, fila }
const sessoes = new Map();          // sessaoId -> { pty, buffer, canteiro }
let dirEstado = null;
let arquivoSettings = null;
let arquivoBackup = null;
let contextoGlobal = null;

let contador = 0;
function novoId() {
  contador += 1;
  return 'k' + Date.now().toString(36) + contador.toString(36);
}

// ---------- processo das sessoes ----------

function config() {
  const c = vscode.workspace.getConfiguration('canteiro');
  return { comando: c.get('comando', 'claude').trim(), shell: c.get('shell', 'powershell.exe') };
}

// A extensao do Claude Code anota em ~/.claude/ide/<porta>.lock a porta que a
// CLI usa para abrir diff no editor e ler a selecao. O terminal do VS Code
// recebe essa porta em CLAUDE_CODE_SSE_PORT; aqui achamos a da nossa janela.
function dirConfigClaude() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function portaIde() {
  const dir = path.join(dirConfigClaude(), 'ide');
  let nomes = [];
  try { nomes = fs.readdirSync(dir).filter(n => n.endsWith('.lock')); } catch (_) { return null; }
  const locks = [];
  for (const nome of nomes) {
    try {
      const caminho = path.join(dir, nome);
      const dados = JSON.parse(fs.readFileSync(caminho, 'utf8'));
      locks.push({
        porta: path.basename(nome, '.lock'), pid: dados.pid,
        pastas: dados.workspaceFolders || [], quando: fs.statSync(caminho).mtimeMs,
      });
    } catch (_) { /* lock ilegivel: ignora */ }
  }
  const nossas = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
  const vivo = pid => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
  return escolherPorta(locks, nossas, vivo);
}

// A status line que o usuario ja usa (a do Orca, por exemplo): o relator toma
// o lugar dela nas sessoes do Canteiro e repassa para ela.
function statusLineOriginal() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dirConfigClaude(), 'settings.json'), 'utf8'));
    return (s.statusLine && s.statusLine.type === 'command' && s.statusLine.command) || '';
  } catch (_) { return ''; }
}

// O caminho vem do proprio claude (transcript_path do hook). Sem ele, nao da
// para afirmar que a conversa existe: a rede de seguranca resolve depois.
function conversaExiste(transcrito) {
  if (!transcrito) return false;
  try { return fs.statSync(transcrito).size > 0; } catch (_) { return false; }
}

function ambiente(id) {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'vscode' };
  const porta = portaIde();
  if (porta) env.CLAUDE_CODE_SSE_PORT = porta;
  env.CLAUDE_CODE_AUTO_CONNECT_IDE = 'true';
  env.CANTEIRO_SESSAO = id;
  env.CANTEIRO_ESTADO = dirEstado;
  env.CANTEIRO_STATUSLINE_ORIGINAL = statusLineOriginal();
  return env;
}

async function abrirSessao(canteiroId, id, cwd, cols, rows, modelo, esforco, conversa, retomar, transcrito) {
  const existente = sessoes.get(id);
  if (existente) {
    // Mesmo host, webview recriado: o processo segue vivo aqui do lado.
    existente.canteiro = canteiroId;
    if (existente.buffer) enviar(canteiroId, { t: 'dados', id, dados: existente.buffer });
    existente.pty.resize(Math.max(cols, 2), Math.max(rows, 2));
    enviarStatus(id);
    return;
  }

  if (!fs.existsSync(cwd)) {
    enviar(canteiroId, { t: 'dados', id, dados: `
[31mPasta nao existe: ${cwd}[0m
` });
    return;
  }

  const { comando, shell } = config();
  // Primeiro filtro barato: sem arquivo nenhum da conversa nao ha o que
  // retomar. O caso do arquivo que existe mas esta vazio cai na rede de
  // seguranca mais abaixo, que le a propria resposta do claude.
  const voltar = retomar
    && vscode.workspace.getConfiguration('canteiro').get('continuar', true)
    && conversaExiste(transcrito);
  const linha = linhaDeComando(comando, modelo, esforco, arquivoSettings, conversa, voltar);
  const args = linha ? ['-NoLogo', '-NoExit', '-Command', linha] : ['-NoLogo'];

  let processo;
  try {
    processo = await Cliente.abrir(id, {
      shell, args, cwd, env: ambiente(id), cols: Math.max(cols, 2), rows: Math.max(rows, 2),
    });
  } catch (erro) {
    enviar(canteiroId, { t: 'dados', id, dados: `
[31mNao abriu a sessao: ${erro.message}[0m
` });
    return;
  }
  // Sessao que ja estava rodando no servidor: a conversa continua de onde
  // parou, entao nao se apaga o estado dela nem se vigia recusa de retomada.
  if (!processo.anexou) apagarEstado(id);

  const registro = {
    pty: processo, buffer: '', canteiro: canteiroId,
    vendoRecusa: voltar && !processo.anexou,
  };
  sessoes.set(id, registro);

  // Se a conversa nao der para retomar, o claude diz e sai. Em vez de deixar
  // o painel morto, sobe de novo sem retomar. So nos primeiros segundos, para
  // nao reagir a essa frase aparecendo dentro de uma conversa qualquer.
  if (registro.vendoRecusa) {
    setTimeout(() => { registro.vendoRecusa = false; }, 20000);
  }

  // Tela de volta depois de um reload: o servidor devolve tudo que ja saiu.
  // Nao passa pelas heuristicas, que reagiriam a texto velho.
  processo.onInicio(antigo => {
    registro.buffer = antigo;
    if (antigo) enviar(registro.canteiro, { t: 'dados', id, dados: antigo });
    enviarStatus(id);
  });

  processo.onData(dados => {
    registro.buffer += dados;
    if (registro.buffer.length > MAX_BUFFER) registro.buffer = registro.buffer.slice(-MAX_BUFFER);

    // Conversa viva em outro lugar: o claude manda usar `attach`. Obedecemos,
    // em vez de deixar o painel parado no prompt do shell.
    if (registro.vendoRecusa) {
      const fundo = rodandoAoFundo(registro.buffer);
      if (fundo) {
        registro.vendoRecusa = false;
        console.log('Canteiro: conversa ' + fundo + ' roda ao fundo; anexando.');
        // ponytail: espera fixa ate o shell voltar ao prompt; o claude sai logo
        // depois da frase. Se faltar, sobe para 2000.
        setTimeout(() => {
          if (sessoes.get(id) === registro) registro.pty.write('claude attach ' + fundo + '\r');
        }, 1200);
        enviar(registro.canteiro, { t: 'dados', id, dados });
        return;
      }
    }

    if (registro.vendoRecusa && recusouRetomar(registro.buffer)) {
      registro.vendoRecusa = false;
      console.log('Canteiro: conversa ' + conversa + ' nao pode ser retomada; subindo limpa.');
      matarSessao(id);
      enviar(canteiroId, { t: 'limpar', id });
      void abrirSessao(canteiroId, id, cwd, cols, rows, modelo, esforco, '', false, '');
      return;
    }
    enviar(registro.canteiro, { t: 'dados', id, dados });
  });
  processo.onExit(({ exitCode }) => {
    // A troca por uma sessao nova ja tirou este registro do mapa: nao avisa
    // que "saiu", senao o painel aparece encerrado durante a troca.
    if (sessoes.get(id) !== registro) return;
    sessoes.delete(id);
    enviar(registro.canteiro, { t: 'saiu', id, codigo: exitCode });
  });
}

function matarSessao(id) {
  const s = sessoes.get(id);
  if (!s) return;
  sessoes.delete(id);
  apagarEstado(id);
  try { s.pty.kill(); } catch (_) { /* ja morreu */ }
}

// Cola como se tivesse sido arrastado para um terminal: o claude reconhece
// caminho de imagem colado e anexa a imagem.
function colarCaminhos(id, caminhos) {
  const s = sessoes.get(id);
  const texto = caminhosParaColar(caminhos);
  if (s && texto) s.pty.write('\x1b[200~' + texto + '\x1b[201~');
}

function gravarSolto(nome, base64) {
  const bytes = Buffer.from(String(base64 || ''), 'base64');
  if (!bytes.length || bytes.length > LIMITE_SOLTAR) return null;
  const dir = path.join(os.tmpdir(), 'canteiro');
  fs.mkdirSync(dir, { recursive: true });
  const destino = path.join(dir, Date.now().toString(36) + '-' + nomeSeguro(nome));
  fs.writeFileSync(destino, bytes);
  return destino;
}

// ---------- modelo real e avisos (relator.js) ----------

function apagarEstado(id) {
  if (!dirEstado) return;
  for (const sufixo of ['.status.json', '.evento.json']) {
    try { fs.unlinkSync(path.join(dirEstado, id + sufixo)); } catch (_) { /* nao havia */ }
  }
}

function lerJson(caminho) {
  try { return JSON.parse(fs.readFileSync(caminho, 'utf8')); } catch (_) { return null; }
}

function enviarStatus(id) {
  const s = sessoes.get(id);
  if (!s || !dirEstado) return;
  const st = lerJson(path.join(dirEstado, id + '.status.json'));
  if (st) {
    enviar(s.canteiro, { t: 'estadoSessao', id, modelo: st.modelo, nomeModelo: st.nomeModelo, esforco: st.esforco });
  }
}

// ---------- entrada de fora: a Nina digita nas sessoes ----------

// Toda sessao viva, com o nome e a pasta que ele ve na tela. E por aqui que
// quem esta de fora descobre para quem falar: o nome do painel e o nome que
// ele usa quando fala ("o do caixa"), nao um codigo.
function sessoesVivas() {
  const lista = [];
  for (const c of canteiros) {
    for (const g of c.guias || []) {
      if (!g.raiz) continue;
      for (const no of Arvore.sessoes(g.raiz)) {
        if (!sessoes.has(no.id)) continue;
        lista.push({
          id: no.id, nome: no.nome || g.nome || '', pasta: no.pasta || '',
          conversa: no.conversa || '', transcrito: no.transcrito || '',
          canteiro: c.nome || '', guia: g.nome || '',
        });
      }
    }
  }
  return lista;
}

function gravarAtomico(nome, dados) {
  const destino = path.join(dirEstado, nome);
  try {
    fs.writeFileSync(destino + '.tmp', JSON.stringify(dados));
    fs.renameSync(destino + '.tmp', destino);
  } catch (_) { /* sem resposta, quem pediu desiste no tempo dele */ }
}

// A Nina escreve estado\_entrada.json; aqui o texto entra no terminal da
// sessao como se ele tivesse digitado -- ele VE chegar e ve a sessao
// responder. O resultado volta em _entrada.ack.json, porque sem confirmacao
// ela ja disse "mandei" para sessao que nunca recebeu nada.
function atenderEntrada() {
  const arq = path.join(dirEstado, '_entrada.json');
  const pedido = lerJson(arq);
  try { fs.unlinkSync(arq); } catch (_) { /* ja saiu */ }
  if (!pedido) return;
  const ack = dados => gravarAtomico('_entrada.ack.json',
    { pedido: pedido.id || '', quando: Date.now(), ...dados });

  if (pedido.oque === 'listar') return ack({ ok: true, sessoes: sessoesVivas() });

  const texto = String(pedido.texto || '');
  if (!texto.trim()) return ack({ ok: false, erro: 'pedido sem texto' });

  const alvo = acharPorAlvo(sessoesVivas(), pedido.alvo || '');
  if (!alvo) {
    return ack({ ok: false, erro: 'nenhuma sessao casa com "' + (pedido.alvo || '') + '"',
                 sessoes: sessoesVivas() });
  }
  if (alvo.ambiguo) {
    return ack({ ok: false, erro: 'mais de uma sessao casa com "' + pedido.alvo + '"',
                 sessoes: alvo.ambiguo });
  }
  const s = sessoes.get(alvo.id);
  if (!s) return ack({ ok: false, erro: 'essa sessao nao esta mais aberta' });

  // Colagem entre parenteses: o claude recebe as quebras de linha como texto
  // em vez de enviar meia mensagem na primeira delas.
  try {
    s.pty.write('\x1b[200~' + texto.replace(/\r?\n/g, '\r') + '\x1b[201~');
  } catch (erro) {
    return ack({ ok: false, erro: 'nao deu para escrever no terminal: ' + erro.message });
  }
  // O ENTER vai separado e um pouco depois: o claude precisa de um instante
  // para fechar a colagem antes de aceitar a submissao.
  if (pedido.enter !== false) {
    setTimeout(() => { try { s.pty.write('\r'); } catch (_) { /* saiu no meio */ } }, 150);
  }
  ack({ ok: true, id: alvo.id, nome: alvo.nome, pasta: alvo.pasta,
        conversa: alvo.conversa, transcrito: alvo.transcrito });
}

// O relator grava; aqui vira mensagem para a aba dona da sessao. fs.watch
// dispara mais de uma vez por gravacao, entao cada arquivo espera 80 ms quieto.
function vigiarEstado(contexto) {
  const esperas = new Map();
  let vigia;
  try {
    vigia = fs.watch(dirEstado, (_ev, nome) => {
      if (!nome || !nome.endsWith('.json')) return;
      clearTimeout(esperas.get(nome));
      esperas.set(nome, setTimeout(() => {
        esperas.delete(nome);
        if (nome === '_entrada.json') return atenderEntrada();
        if (nome.startsWith('_entrada.')) return;      // o ack e nosso
        const [id, tipo] = nome.split('.');
        const s = sessoes.get(id);
        if (!s) return;
        if (tipo === 'status') enviarStatus(id);
        else if (tipo === 'evento') {
          const ev = lerJson(path.join(dirEstado, nome));
          if (ev) {
            enviar(s.canteiro, {
              t: 'evento', id, tipo: ev.tipo, mensagem: ev.mensagem || '',
              conversa: ev.conversa || '', transcrito: ev.transcrito || '',
            });
          }
        }
      }, 80));
    });
  } catch (erro) {
    console.error('Canteiro: nao vigiou ' + dirEstado + ': ' + erro.message);
    return;
  }
  contexto.subscriptions.push({ dispose: () => vigia.close() });
}

// ---------- estado ----------

// A aba do VS Code nao aceita CSS nosso: piscar e trocar o proprio titulo.
// Marca some quando o webview avisa que nao ha mais sessao sem ler.
const piscando = new Map();          // canteiroId -> timer

function piscarAba(id, tipo) {
  clearInterval(piscando.get(id));
  piscando.delete(id);
  const nome = () => {
    const c = canteiroDe(id);
    return c ? c.nome : null;
  };
  const aba = abas.get(id);
  const atual = nome();
  if (aba && atual) aba.painel.title = atual;
  if (!tipo || !aba || !atual) return;
  const marca = tipo === 'atencao' ? '● ' : '○ ';
  let ligado = false;
  const t = setInterval(() => {
    const a = abas.get(id);
    const n = nome();
    if (!a || !n) { clearInterval(t); piscando.delete(id); return; }
    ligado = !ligado;
    a.painel.title = (ligado ? marca : '') + n;
  }, 900);
  piscando.set(id, t);
}

function canteiroDe(id) {
  return canteiros.find(c => c.id === id) || null;
}

// Guarda nos dois lugares: no armazenamento do VS Code e num arquivo. Se um
// deles se perder (janela fechada de supetao, perfil novo), o outro traz tudo
// de volta. O arquivo e gravado por cima de um .tmp para nao ficar pela metade.
function salvar() {
  const estado = { versao: 3, quando: Date.now(), canteiros };
  if (arquivoBackup) {
    try {
      fs.writeFileSync(arquivoBackup + '.tmp', JSON.stringify(estado, null, 2));
      fs.renameSync(arquivoBackup + '.tmp', arquivoBackup);
    } catch (_) { /* sem backup: o do VS Code ainda vale */ }
  }
  return contextoGlobal.workspaceState.update(CHAVE_ESTADO, estado);
}

function lerBackup() {
  try { return JSON.parse(fs.readFileSync(arquivoBackup, 'utf8')); } catch (_) { return null; }
}

// Quais canteiros estavam abertos quando a janela fechou.
function marcarAberto(canteiroId, aberto) {
  const c = canteiroDe(canteiroId);
  if (!c || c.aberto === aberto) return;
  c.aberto = aberto;
  salvar();
}

// Mensagem mandada antes de a aba dizer 'pronto' se perderia; segura na fila.
function enviar(canteiroId, msg) {
  // A janela do PiP mostra a mesma sessao por fora do VS Code.
  if (msg.id && (msg.t === 'dados' || msg.t === 'limpar' || msg.t === 'saiu')) {
    Pip.emitir(msg.id, msg.t, msg.dados || '');
  }
  const aba = abas.get(canteiroId);
  if (!aba) return;
  if (!aba.pronto) {
    aba.fila.push(msg);
    return;
  }
  aba.painel.webview.postMessage(msg);
}

function pastaBase() {
  const f = vscode.workspace.workspaceFolders;
  return f && f.length ? f[0].uri.fsPath : os.homedir();
}

function subpastas(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules')
      .map(d => d.name)
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  } catch (_) { return []; }
}

// Navega ate a pasta que voce quer, entrando em subpasta quantas vezes
// precisar. Clicar numa pasta entra nela; o primeiro item abre a atual.
async function escolherPasta() {
  let atual = pastaBase();
  for (;;) {
    const filhas = subpastas(atual);
    const acima = path.dirname(atual);
    const itens = [
      { label: '$(check) Abrir esta pasta', description: atual, acao: 'abrir' },
      ...(acima !== atual ? [{ label: '$(arrow-up) ..', description: acima, acao: 'subir' }] : []),
      ...filhas.map(n => ({ label: '$(folder) ' + n, acao: 'entrar', nome: n })),
      { label: '$(folder-opened) Procurar no disco…', acao: 'dialogo' },
    ];
    const escolha = await vscode.window.showQuickPick(itens, {
      title: 'Abrir pasta · ' + atual,
      placeHolder: filhas.length ? 'Clique numa pasta para entrar nela' : 'Sem subpastas aqui',
      matchOnDescription: true,
    });
    if (!escolha) return null;
    if (escolha.acao === 'abrir') return atual;
    if (escolha.acao === 'subir') atual = acima;
    else if (escolha.acao === 'entrar') atual = path.join(atual, escolha.nome);
    else {
      const uri = await vscode.window.showOpenDialog({
        canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
        defaultUri: vscode.Uri.file(atual), openLabel: 'Abrir nesta pasta',
      });
      if (uri && uri[0]) return uri[0].fsPath;
    }
  }
}

// ---------- webview ----------

function html(webview, raizExt) {
  const uri = nome => webview.asWebviewUri(vscode.Uri.joinPath(raizExt, 'media', nome));
  const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `font-src ${webview.cspSource}`,
  ].join('; ');
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${uri('xterm.css')}">
<link rel="stylesheet" href="${uri('canteiro.css')}">
</head>
<body>
<div class="guias" id="guias" role="tablist" aria-label="Pastas deste canteiro"></div>
<div class="palco" id="palco"></div>
<script nonce="${nonce}" src="${uri('xterm.js')}"></script>
<script nonce="${nonce}" src="${uri('addon-fit.js')}"></script>
<script nonce="${nonce}" src="${uri('arvore.js')}"></script>
<script nonce="${nonce}" src="${uri('canteiro.js')}"></script>
</body>
</html>`;
}

function montar(contexto, canteiro, painel) {
  painel.title = canteiro.nome;
  painel.iconPath = new vscode.ThemeIcon('layout');
  painel.webview.options = {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(contexto.extensionUri, 'media')],
  };
  painel.webview.html = html(painel.webview, contexto.extensionUri);
  abas.set(canteiro.id, { painel, pronto: false, fila: [] });
  marcarAberto(canteiro.id, true);

  painel.webview.onDidReceiveMessage(async msg => {
    const c = canteiroDe(canteiro.id);
    if (!c) return;
    switch (msg.t) {
      case 'pronto': {
        const aba = abas.get(c.id);
        aba.pronto = true;
        aba.painel.webview.postMessage({
          t: 'estado', canteiroId: c.id, guias: c.guias, guiaAtiva: c.guiaAtiva,
          modelos: LISTA_MODELOS, som: vscode.workspace.getConfiguration('canteiro').get('som', true),
        });
        const pendentes = aba.fila;
        aba.fila = [];
        pendentes.forEach(m => aba.painel.webview.postMessage(m));
        break;
      }
      case 'salvar':
        c.guias = msg.guias;
        c.guiaAtiva = msg.guiaAtiva;
        await salvar();
        break;
      case 'abrir':
        void abrirSessao(c.id, msg.id, msg.cwd, msg.cols, msg.rows, msg.modelo, msg.esforco,
          msg.conversa, msg.retomar, msg.transcrito);
        break;
      case 'entrada': {
        const s = sessoes.get(msg.id);
        if (s) s.pty.write(msg.dados);
        break;
      }
      case 'tamanho': {
        const s = sessoes.get(msg.id);
        if (s && msg.cols > 1 && msg.rows > 1) {
          try { s.pty.resize(msg.cols, msg.rows); } catch (_) { /* processo saindo */ }
        }
        break;
      }
      case 'fechar':
        matarSessao(msg.id);
        break;
      case 'escolherPasta': {
        const pasta = await escolherPasta();
        if (pasta) enviar(c.id, { t: 'novaGuia', pasta });
        break;
      }
      case 'soltarUris': {
        const caminhos = (msg.uris || []).map(u => {
          try {
            const uri = vscode.Uri.parse(u, true);
            return uri.scheme === 'file' ? uri.fsPath : null;
          } catch (_) { return null; }
        });
        colarCaminhos(msg.id, caminhos);
        break;
      }
      case 'soltarArquivo': {
        try {
          const destino = gravarSolto(msg.nome, msg.base64);
          if (destino) colarCaminhos(msg.id, [destino]);
        } catch (erro) {
          vscode.window.showErrorMessage('Canteiro: nao gravou o arquivo solto: ' + erro.message);
        }
        break;
      }
      case 'reiniciar':
        matarSessao(msg.id);
        void abrirSessao(c.id, msg.id, msg.cwd, msg.cols, msg.rows, msg.modelo, msg.esforco, '', false, '');
        break;
      case 'avisar': {
        if (!vscode.workspace.getConfiguration('canteiro').get('avisos', true)) break;
        const atencao = msg.tipo === 'atencao';
        const onde = c.nome + ' · ' + msg.titulo;
        const texto = atencao
          ? `${onde} está esperando você${msg.mensagem ? ': ' + msg.mensagem : ''}`
          : `${onde} terminou de responder`;
        const mostrar = atencao ? 'showWarningMessage' : 'showInformationMessage';
        vscode.window[mostrar]('Canteiro · ' + texto, 'Abrir').then(r => {
          const aba = abas.get(c.id);
          if (r !== 'Abrir' || !aba) return;
          aba.painel.reveal();
          enviar(c.id, { t: 'focarSessao', id: msg.id });
        });
        break;
      }
      // PiP: janela propria, fora do VS Code, so com esta sessao.
      case 'flutuar': {
        if (!sessoes.has(msg.id)) {
          vscode.window.showInformationMessage('Canteiro: esta sessao ainda nao subiu.');
          break;
        }
        try {
          await Pip.abrir(msg.id, {
            raiz: contexto.extensionPath,
            media: path.join(contexto.extensionPath, 'media'),
            nome: () => msg.nome || 'sessao',
            buffer: id => (sessoes.get(id) || {}).buffer || '',
            entrada: (id, dados) => { const r = sessoes.get(id); if (r) r.pty.write(dados); },
            tamanho: (id, cols, rows) => {
              const r = sessoes.get(id);
              if (r) { try { r.pty.resize(cols, rows); } catch (_) { /* saindo */ } }
            },
            fechou: id => enviar(c.id, { t: 'pipFechou', id }),
            falhou: erro => vscode.window.showErrorMessage(
              'Canteiro: a janela flutuante nao abriu (' + erro.message + '). Precisa de Python com pywebview.'),
          });
        } catch (erro) {
          vscode.window.showErrorMessage('Canteiro: ponte do PiP nao subiu: ' + erro.message);
        }
        break;
      }
      case 'fecharPip':
        Pip.fechar(msg.id);
        break;
      case 'avisoAba':
        piscarAba(c.id, msg.tipo || '');
        break;
      case 'renomear':
        await renomear(c.id);
        break;
    }
  }, undefined, contexto.subscriptions);

  // Fechar a aba solta a tela, nunca os processos: eles moram no servidor de
  // sessoes. Recarregar a janela do VS Code passa por aqui, e matar daqui era
  // justamente o que derrubava sessao em andamento. Quem encerra de verdade e
  // o botao de fechar a sessao, fechar a guia ou apagar o canteiro.
  painel.onDidDispose(() => {
    clearInterval(piscando.get(canteiro.id));
    piscando.delete(canteiro.id);
    abas.delete(canteiro.id);
    marcarAberto(canteiro.id, false);
    for (const [id, s] of [...sessoes]) {
      if (s.canteiro !== canteiro.id) continue;
      if (s.pty.desligar) s.pty.desligar();
      sessoes.delete(id);
    }
  }, undefined, contexto.subscriptions);
}

// Rotulos das abas de Canteiro que o VS Code ja tem, montadas ou nao.
function rotulosDeAbas() {
  const rotulos = [];
  try {
    for (const grupo of vscode.window.tabGroups.all) {
      for (const aba of grupo.tabs) {
        const entrada = aba.input;
        const tipo = entrada && entrada.viewType;
        if (typeof tipo === 'string' && tipo.includes(TIPO_PAINEL)) rotulos.push(aba.label);
      }
    }
  } catch (_) { /* API de abas indisponivel: segue sem ela */ }
  return rotulos;
}

// Fecha abas de Canteiro com este rotulo que ainda nao foram montadas. So e
// chamada depois de confirmar que este canteiro nao tem aba viva.
function fecharAbasAdormecidas(nome) {
  try {
    const alvo = [];
    for (const grupo of vscode.window.tabGroups.all) {
      for (const aba of grupo.tabs) {
        const tipo = aba.input && aba.input.viewType;
        if (typeof tipo === 'string' && tipo.includes(TIPO_PAINEL) && aba.label === nome) alvo.push(aba);
      }
    }
    if (alvo.length) void vscode.window.tabGroups.close(alvo, false);
  } catch (_) { /* API de abas indisponivel: segue sem ela */ }
}

function abrirCanteiro(contexto, canteiro, aoLado) {
  const aberta = abas.get(canteiro.id);
  if (aberta) {
    aberta.painel.reveal();
    return aberta.painel;
  }
  // Uma aba adormecida deste mesmo canteiro viraria aba repetida: fecha antes.
  fecharAbasAdormecidas(canteiro.nome);
  const painel = vscode.window.createWebviewPanel(
    TIPO_PAINEL, canteiro.nome,
    aoLado ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(contexto.extensionUri, 'media')],
    }
  );
  montar(contexto, canteiro, painel);
  return painel;
}

// PiP: tira a aba ativa para uma janela auxiliar do VS Code e, quando esta
// versao tiver o comando, prende no topo. O resto do compacto e CSS.
async function flutuar() {
  await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
  const todos = await vscode.commands.getCommands(true);
  const topo = 'workbench.action.toggleWindowAlwaysOnTop';
  if (todos.includes(topo)) return vscode.commands.executeCommand(topo);
  vscode.window.setStatusBarMessage('Canteiro: esta versao do VS Code nao prende a janela no topo.', 4000);
}

async function novoCanteiro(contexto, nome, aoLado) {
  const c = { id: novoId(), nome: nome || nomeLivre(canteiros.map(x => x.nome)), guias: [], guiaAtiva: null };
  canteiros.push(c);
  await salvar();
  abrirCanteiro(contexto, c, aoLado);
  return c;
}

async function renomear(canteiroId) {
  const c = canteiroDe(canteiroId);
  if (!c) return;
  const nome = await vscode.window.showInputBox({
    prompt: 'Novo nome deste canteiro', value: c.nome,
    validateInput: v => (v.trim() ? null : 'Escreva um nome'),
  });
  if (!nome || !nome.trim()) return;
  c.nome = nome.trim();
  const aba = abas.get(c.id);
  if (aba) aba.painel.title = c.nome;
  await salvar();
}

// O canteiro da aba que esta na frente; com uma so aberta, ela mesma.
function canteiroAtivo() {
  for (const [id, aba] of abas) if (aba.painel.active) return canteiroDe(id);
  if (abas.size === 1) return canteiroDe([...abas.keys()][0]);
  return null;
}

async function escolherCanteiro(contexto) {
  const NOVO = '$(add) Novo canteiro…';
  const itens = [
    ...canteiros.map(c => ({
      label: '$(layout) ' + c.nome,
      description: abas.get(c.id) ? 'aberto' : `${c.guias.length} pasta(s)`,
      id: c.id,
    })),
    { label: NOVO },
  ];
  const escolha = await vscode.window.showQuickPick(itens, { placeHolder: 'Qual canteiro abrir?' });
  if (!escolha) return null;
  if (escolha.id) {
    const c = canteiroDe(escolha.id);
    abrirCanteiro(contexto, c);
    return c;
  }
  return novoCanteiro(contexto);
}

// ---------- ciclo de vida ----------

// A gaveta lateral e processo a parte, com mutex proprio: copia repetida sai
// calada, entao basta mandar abrir sempre que o VS Code sobe.
function ligarGaveta(contexto) {
  if (!vscode.workspace.getConfiguration('canteiro').get('gaveta', true)) return;
  const script = path.join(contexto.extensionPath, 'gaveta', 'gaveta.pyw');
  if (!fs.existsSync(script)) return;
  try {
    cp.spawn('pythonw.exe', [script], {
      detached: true, stdio: 'ignore', cwd: path.dirname(script), windowsHide: true,
    }).unref();
  } catch (erro) {
    console.log('Canteiro: gaveta nao subiu: ' + erro.message);
  }
}

async function activate(contexto) {
  contextoGlobal = contexto;
  const guarda = contexto.globalStorageUri.fsPath;
  dirEstado = path.join(guarda, 'estado');
  arquivoSettings = path.join(guarda, 'sessao-settings.json');
  // Um backup por pasta aberta: canteiros de projetos diferentes nao se misturam.
  const chaveBackup = (pastaBase() || 'sem-pasta').replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(-80);
  arquivoBackup = path.join(guarda, 'layout-' + chaveBackup + '.json');
  try { fs.mkdirSync(guarda, { recursive: true }); } catch (_) { arquivoBackup = null; }

  // O servidor de sessoes precisa estar de pe antes da primeira sessao. Ja
  // rodando de uma janela anterior: reusa, e e isso que devolve as sessoes
  // inteiras depois de um reload.
  try {
    await Cliente.garantir({
      execPath: process.execPath,
      appRoot: vscode.env.appRoot,
      raizExtensao: contexto.extensionPath,
      pastaEstado: guarda,
    });
  } catch (erro) {
    vscode.window.showErrorMessage('Canteiro: ' + erro.message);
    return;
  }

  ligarGaveta(contexto);

  canteiros = migrarEstado(
    salvoMaisNovo(contexto.workspaceState.get(CHAVE_ESTADO, null), arquivoBackup && lerBackup()),
    novoId
  );

  // O relator entra em cada claude por um arquivo de settings extras: a status
  // line dele le o modelo real, os hooks avisam quando a sessao responde.
  try {
    fs.mkdirSync(dirEstado, { recursive: true });
    fs.writeFileSync(arquivoSettings, JSON.stringify(settingsDoRelator(path.join(contexto.extensionPath, 'relator.js')), null, 2));
    vigiarEstado(contexto);
  } catch (erro) {
    // Sem isso as sessoes rodam igual, so sem modelo real e sem avisos.
    arquivoSettings = null;
    vscode.window.showWarningMessage('Canteiro: avisos e modelo real desligados: ' + erro.message);
  }

  contexto.subscriptions.push(
    vscode.commands.registerCommand('canteiro.abrir', async () => {
      if (!canteiros.length) return novoCanteiro(contexto);
      if (canteiros.length === 1) return abrirCanteiro(contexto, canteiros[0]);
      return escolherCanteiro(contexto);
    }),
    vscode.commands.registerCommand('canteiro.flutuar', async () => {
      const c = canteiroAtivo() || (canteiros.length ? await escolherCanteiro(contexto) : await novoCanteiro(contexto));
      if (!c) return;
      abrirCanteiro(contexto, c);
      await flutuar();
    }),
    vscode.commands.registerCommand('canteiro.novo', () => novoCanteiro(contexto)),
    vscode.commands.registerCommand('canteiro.novoAoLado', () => novoCanteiro(contexto, null, true)),
    vscode.commands.registerCommand('canteiro.renomear', async () => {
      const c = canteiroAtivo();
      if (c) return renomear(c.id);
      const escolhido = await escolherCanteiro(contexto);
      if (escolhido) return renomear(escolhido.id);
    }),
    vscode.commands.registerCommand('canteiro.apagar', async () => {
      const itens = canteiros.map(c => ({ label: '$(trash) ' + c.nome, description: `${c.guias.length} pasta(s)`, id: c.id }));
      const escolha = await vscode.window.showQuickPick(itens, { placeHolder: 'Apagar qual canteiro? As pastas dele somem da lista.' });
      if (!escolha) return;
      const sim = await vscode.window.showWarningMessage(
        `Apagar o canteiro "${canteiroDe(escolha.id).nome}"?`, { modal: true }, 'Apagar'
      );
      if (sim !== 'Apagar') return;
      const aba = abas.get(escolha.id);
      if (aba) aba.painel.dispose();
      canteiros = canteiros.filter(c => c.id !== escolha.id);
      await salvar();
    }),
    // Sem argumento vem do botao; com uri, do clique direito numa pasta.
    vscode.commands.registerCommand('canteiro.novaGuia', async uri => {
      const c = canteiroAtivo() || (canteiros.length ? await escolherCanteiro(contexto) : await novoCanteiro(contexto));
      if (!c) return;
      const pasta = uri && uri.fsPath ? uri.fsPath : await escolherPasta();
      if (!pasta) return;
      abrirCanteiro(contexto, c);
      enviar(c.id, { t: 'novaGuia', pasta });
    }),
    // Depois de recarregar a janela o VS Code reabre as abas; os processos
    // morreram com o host antigo, entao as sessoes sobem de novo do zero.
    vscode.window.registerWebviewPanelSerializer(TIPO_PAINEL, {
      async deserializeWebviewPanel(painel, estado) {
        const c = (estado && canteiroDe(estado.canteiroId))
          || canteiros.find(x => x.nome === painel.title)
          || null;
        if (!c) {
          painel.dispose();
          return;
        }
        if (abas.has(c.id)) {
          painel.dispose(); // ja reaberta: nao duplica
          return;
        }
        montar(contexto, c, painel);
      },
    })
  );

  // A versao fica a vista: ja perdemos tempo sem saber qual estava rodando.
  const versao = (contexto.extension && contexto.extension.packageJSON.version) || '?';
  const botao = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  botao.text = '$(layout) Canteiro';
  botao.tooltip = 'Abrir um canteiro (Ctrl+Alt+C) — versão ' + versao;
  botao.command = 'canteiro.abrir';
  botao.show();

  // Logo a direita do Canteiro: escolhe a pasta e abre uma guia nela.
  const pasta = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  pasta.text = '$(folder) Pasta';
  pasta.tooltip = 'Abrir uma pasta neste canteiro';
  pasta.command = 'canteiro.novaGuia';
  pasta.show();

  contexto.subscriptions.push(botao, pasta);

  // O VS Code restaura as abas sozinho, mas so monta cada uma quando voce
  // clica nela; ate la ela existe apenas como aba. Reabrimos so o que nao
  // tem aba alguma, senao cada reload criava uma aba repetida.
  const reabrir = setTimeout(() => {
    if (!vscode.workspace.getConfiguration('canteiro').get('reabrir', true)) return;
    canteirosParaReabrir(canteiros, [...abas.keys()], rotulosDeAbas())
      .forEach(c => abrirCanteiro(contexto, c));
  }, 1500);
  contexto.subscriptions.push({ dispose: () => clearTimeout(reabrir) });
}

// Sair do VS Code deixa as sessoes rodando no servidor; elas voltam na
// proxima abertura. O servidor se encerra sozinho depois de meia hora vazio.
function deactivate() {
  Pip.fecharTudo();
  for (const s of sessoes.values()) if (s.pty.desligar) s.pty.desligar();
  sessoes.clear();
}

module.exports = { activate, deactivate };
