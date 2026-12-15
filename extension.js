const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cp = require('child_process');
const readline = require('readline');
const Editor = require('./editor');
const {
  LISTA_MODELOS, linhaDeComando, settingsDoRelator, escolherPorta, pythonDoDitado, shellDaSessao, argsDoShell,
  caminhosParaColar, nomeSeguro, migrarEstado, nomeLivre, salvoMaisNovo, numerar,
  recusouRetomar, rodandoAoFundo, canteirosParaReabrir, acharPorAlvo,
  imagemColada, resolverCaminho, ehTexto, freioAbrir, reordenarNoLugar, podeSubir, paraFechar,
  resumoDaConversa, planoDaFaxina, juntarCanteiros, horaDaFaxina, dataLocal,
} = require('./lib');
const Arvore = require('./media/arvore.js');
const Pip = require('./pip.js');
const Cliente = require('./cliente.js');
const Ctx = require('./contexto.js');
const Mudanca = require('./mudanca.js');

const TIPO_PAINEL = 'canteiro';
const CHAVE_ESTADO = 'canteiro.canteiros';
const CHAVE_ESTILO = 'canteiro.estilo';
const CHAVE_PORTA = 'canteiro.portaPonte';
const CHAVE_LARGURA = 'canteiro.larguraLateral'; // px da barra lateral, em todas as janelas
const CHAVE_ATIVA_TODOS = 'canteiro.guiaAtivaTodos';
const CHAVE_CADERNO = 'canteiro.caderno';     // conversas colhidas, para retomar
const CHAVE_SEMENTES = 'canteiro.sementes';   // { pasta: [{ id, texto, quando }] }
const CHAVE_FAXINA = 'canteiro.faxinaUltima'; // dia da ultima faxina oferecida
const resumos = new Map();          // sessaoId -> { pedido, fala, pergunta } (onde parou)
const remapa = new Map();           // canteiro que a faxina juntou -> o que ficou
// Estilo guias: uma aba por canteiro. Lateral e empilhado: todos os
// canteiros numa aba so, com este id no lugar do id do canteiro.
const TODOS = '*';
const TITULO_TODOS = 'Canteiros';
let estiloGlobal = 'guias';
let ativaTodos = null;               // guia ativa da aba unica
const iniciosNovas = [];             // quando subiram as ultimas sessoes novas (freio)
// Quanto da saida de cada sessao guardamos para redesenhar o terminal se o
// webview for recriado. ponytail: corte por caracteres, nao por linhas.
const MAX_BUFFER = 400_000;
const LIMITE_SOLTAR = 25 * 1024 * 1024;

// Cada canteiro e uma aba do editor. O estado de todos mora em workspaceState;
// abas abertas ficam aqui, indexadas pelo id do canteiro.
let canteiros = [];                 // [{ id, nome, guias, guiaAtiva }]
const numeros = new Map();          // sessaoId -> numero (ver numerar)
let proximoNumero = 1;
const abas = new Map();             // canteiroId -> { painel, pronto, fila }
const sessoes = new Map();          // sessaoId -> { pty, buffer, canteiro }
let copiaSua = null;                 // promessa do texto que estava copiado (ver guardarCopia)
let copiaQuando = 0;
let ponte = null;                    // ligacao do claude com o editor (editor.js)
let emFoco = null;                   // ultima sessao em que voce clicou ou digitou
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
  return { comando: c.get('comando', 'claude').trim(), shell: shellDaSessao(c.get('shell', '')) };
}

// So se a ponte do Canteiro nao subiu: a da extensao oficial, se houver.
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
  const porta = (ponte && ponte.porta()) || portaIde();
  if (porta) env.CLAUDE_CODE_SSE_PORT = porta;
  env.CLAUDE_CODE_AUTO_CONNECT_IDE = 'true';
  env.CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL = 'true';   // a ponte e nossa: nao instalar a extensao oficial
  env.CANTEIRO_SESSAO = id;
  env.CANTEIRO_ESTADO = dirEstado;
  env.CANTEIRO_VER = path.join(__dirname, 'ver.js');   // node "$CANTEIRO_VER" a.png: imagem na janelinha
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
  const args = argsDoShell(linha, shell);

  let processo;
  try {
    const cfg = vscode.workspace.getConfiguration('canteiro');
    const no = sessoesVivas(true).find(s => s.id === id);
    processo = await Cliente.abrir(id, {
      shell, args, cwd, env: ambiente(id), cols: Math.max(cols, 2), rows: Math.max(rows, 2),
      teto: cfg.get('maxSessoes', 20), dormir: cfg.get('dormirMinutos', 30) * 60000,
      rotulo: no ? rotuloDe(no) : path.basename(cwd),
    });
  } catch (erro) {
    if (erro.segurada) return enviar(canteiroId, { t: 'segurada', id, motivo: erro.message, cheio: true });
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

  // O servidor de sessoes morreu e levou o processo junto. Sem isto o painel
  // seguia parecendo vivo, as teclas iam para uma porta morta e so o reload
  // destravava. O webview pede a sessao de novo, retomando a conversa.
  processo.onCaiu(() => {
    if (sessoes.get(id) !== registro) return;
    sessoes.delete(id);
    enviar(registro.canteiro, { t: 'caiu', id });
  });

  // Parada demais: o servidor fechou o claude. A aba volta no clique.
  processo.onDormiu(minutos => {
    if (sessoes.get(id) !== registro) return;
    sessoes.delete(id);
    enviar(registro.canteiro, { t: 'dormiu', id, minutos });
  });
}

const rotuloDe = s => (s.num ? '#' + s.num + ' ' : '') + (s.nome || path.basename(s.pasta || ''));

// Teto cheio e voce clicou na aba segurada: em vez de recusar de novo, mostra
// as sessoes paradas ha mais tempo (todas as janelas) para voce fechar. A
// fechada dorme: a aba fica e retoma a conversa no clique. O teto continua.
async function liberarVaga(id, teto) {
  const vivas = await Cliente.lista();
  if (vivas.length < teto || vivas.some(s => s.id === id)) return false;
  const nomes = new Map(sessoesVivas(true).map(s => [s.id, rotuloDe(s)]));
  const escolha = await vscode.window.showQuickPick(paraFechar(vivas, nomes, Date.now()), {
    canPickMany: true,
    title: vivas.length + ' sessões abertas (teto ' + teto + '). Feche alguma para abrir ' + (nomes.get(id) || 'esta'),
    placeHolder: 'Paradas há mais tempo no topo; Enter fecha as marcadas. A aba fica e retoma a conversa no clique.',
  });
  if (!escolha || !escolha.length) return false;
  await Promise.all(escolha.map(s => Cliente.adormecer(s.id)));
  return true;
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

// ---------- ditado de fora (Whisper da Nina) ----------
// Um ditado so para a maquina inteira: o modelo ocupa 1,5 GB da placa de video.
// O texto de cada frase cai no prompt da sessao escolhida, sem Enter, com
// qualquer janela na frente.
let ditado = null;   // { proc, id, parando }

function avisarDitado() {
  const id = ditado && !ditado.parando ? ditado.id : null;
  for (const aba of abas.values()) if (aba.pronto) aba.painel.webview.postMessage({ t: 'ditado', id });
  for (const pip of Pip.abertas()) Pip.emitir(pip, 'ditado', pip === id);
}

// Com a janela flutuante, o VS Code pode estar escondido: avisa nos dois.
function erroDitado(id, texto) {
  vscode.window.showErrorMessage('Canteiro: ' + texto);
  Pip.emitir(id, 'aviso', texto);
}

// enviou=true: ele apertou Enter na sessao. O prompt ja foi; frase que ainda
// estivesse transcrevendo cairia no prompt seguinte, entao morre junto.
function pararDitado(enviou = false) {
  if (!ditado || ditado.parando) return;
  const { proc } = ditado;
  ditado.parando = true;
  ditado.enviou = enviou;
  avisarDitado();
  if (enviou) return proc.kill();
  try { proc.stdin.end(); } catch (_) { /* ja saiu */ }   // ele ainda escreve o que ja ouviu
  setTimeout(() => { if (proc.exitCode === null) proc.kill(); }, 15000);
}

function receberDitado(linha) {
  if (!linha || !ditado || ditado.enviou) return;
  if (linha.startsWith('#erro')) {
    erroDitado(ditado.id, 'ditado: ' + linha.slice(6));
  } else if (linha.startsWith('#microfone')) {
    vscode.window.setStatusBarMessage('$(mic) Ditado: ' + linha.slice(11), 6000);
  } else if (!linha.startsWith('#')) {
    // Campo de semente aberto na barra lateral: a frase vai para ele.
    if (ditado.campo) return enviar(ditado.campo, { t: 'ditadoCampo', texto: linha });
    const s = sessoes.get(ditado.id);
    if (s) s.pty.write('\x1b[200~' + linha + ' \x1b[201~');
  }
}

// campo = id da aba cujo campo de semente recebe o ditado (id 'campo').
function alternarDitado(id, campo = null) {
  if (ditado && ditado.parando) return;
  if (ditado && ditado.id === id) return pararDitado();
  if (ditado) {                     // outra sessao: o mesmo ditado muda de destino
    ditado.id = id;
    ditado.campo = campo;
    return avisarDitado();
  }
  if (!campo && !sessoes.get(id)) {
    vscode.window.showWarningMessage('Canteiro: clique na sessão para ela abrir e depois ligue o ditado.');
    return;
  }
  const conf = vscode.workspace.getConfiguration('canteiro');
  const python = pythonDoDitado(conf.get('ditadoPython', ''));
  if (!python || !fs.existsSync(python)) {
    erroDitado(id, 'não achei o Python do ditado (canteiro.ditadoPython): ' + python);
    return;
  }
  const proc = cp.spawn(python, [path.join(contextoGlobal.extensionPath, 'ditado.py'), conf.get('ditadoMicrofone', '')],
    { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  ditado = { proc, id, campo, parando: false };
  avisarDitado();
  let resto = '';
  let erro = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', pedaco => {
    const linhas = (resto + pedaco).split(/\r?\n/);
    resto = linhas.pop();
    linhas.forEach(l => receberDitado(l.trim()));
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', d => { erro = (erro + d).slice(-1500); });
  let acabou = false;
  const fim = codigo => {
    if (acabou) return;
    acabou = true;
    const pediu = ditado && ditado.proc === proc && ditado.parando;
    const alvo = ditado && ditado.proc === proc ? ditado.id : id;
    if (ditado && ditado.proc === proc) ditado = null;
    avisarDitado();
    if (!pediu && codigo !== 0) {
      const ultima = erro.trim().split(/\r?\n/).pop() || ('saiu com ' + codigo);
      erroDitado(alvo, 'o ditado parou. ' + ultima);
    }
  };
  proc.on('error', e => { erro += e.message; fim(-1); });
  proc.on('close', fim);   // close, nao exit: so depois de a ultima frase chegar pelo stdout
}

// Registro dos cliques em link (globalStorage/links.log): quando "nao abre",
// diz se o clique chegou, o que foi achado e o que o Windows recebeu.
function registrarLink(texto) {
  if (!contextoGlobal) return;
  const arq = path.join(contextoGlobal.globalStorageUri.fsPath, 'links.log');
  try {
    if (fs.existsSync(arq) && fs.statSync(arq).size > 200_000) fs.rmSync(arq);
    fs.appendFileSync(arq, new Date().toISOString() + ' v' + contextoGlobal.extension.packageJSON.version + ' ' + texto + '\n');
  } catch (_) { /* registro nunca derruba o clique */ }
}

// Abre no programa padrao do Windows: site no navegador, pasta no Explorador,
// docx no Word. Direto, sem passar pelo VS Code: o openExternal dele pede
// confirmacao de "site confiavel" numa janela que pode estar atras do painel,
// e ai o clique parecia nao fazer nada.
function abrirNoWindows(alvo) {
  if (process.platform !== 'win32') return vscode.env.openExternal(/^https?:/i.test(alvo) ? vscode.Uri.parse(alvo, true) : vscode.Uri.file(alvo));
  const pasta = !/^https?:/i.test(alvo) && fs.statSync(alvo).isDirectory();
  // O FileProtocolHandler le o resto da linha cru, espaco incluido: vai sem
  // as aspas que o node poria em "Negocio proprio".
  const filho = pasta
    ? cp.spawn('explorer.exe', [alvo], { detached: true, stdio: 'ignore' })
    : cp.spawn('rundll32.exe', ['url.dll,FileProtocolHandler ' + alvo],
      { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  registrarLink((pasta ? 'explorer ' : 'rundll32 ') + alvo);
  filho.on('error', e => registrarLink('falhou ' + e.message));
  filho.unref();
}

// O terminal so desenha texto: imagem vai para a janelinha do painel como
// data: URI (a webview nao le arquivo fora de media/). Chega por clique num
// caminho de imagem ou pelo ver.js, que o claude roda para mostrar algo.
const MIME_IMAGEM = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon' };
const LIMITE_IMAGEM = 20 * 1024 * 1024;
const ehImagem = c => Object.hasOwn(MIME_IMAGEM, path.extname(c).slice(1).toLowerCase());

function mostrarImagens(id, caminhos) {
  const s = sessoes.get(id);
  if (!s) return false;
  const imagens = [];
  for (const c of caminhos) {
    try {
      if (typeof c !== 'string' || !ehImagem(c) || fs.statSync(c).size > LIMITE_IMAGEM) continue;
      const mime = MIME_IMAGEM[path.extname(c).slice(1).toLowerCase()];
      imagens.push({ caminho: c, dado: 'data:' + mime + ';base64,' + fs.readFileSync(c).toString('base64') });
    } catch (_) { /* sumiu ou travado: fica de fora */ }
  }
  registrarLink('imagem ' + id + ' ' + imagens.length + '/' + caminhos.length);
  if (!imagens.length) return false;
  enviar(s.canteiro, { t: 'imagem', id, imagens });
  return true;
}

// Clique em [Image #3]: tira a imagem da conversa salva. Vira arquivo
// temporario para a janelinha e o visualizador tratarem como outra qualquer.
async function abrirColada(id, n) {
  const g = canteiros.flatMap(c => c.guias || []).find(x => x.raiz && Arvore.achar(x.raiz, id));
  const no = g && Arvore.achar(g.raiz, id);
  let im = null;
  try {
    const linhas = readline.createInterface({ input: fs.createReadStream(no.transcrito), crlfDelay: Infinity });
    for await (const l of linhas) im = imagemColada(l, n) || im;   // numero repetido: vale a ultima
  } catch (_) { /* sessao sem conversa salva ainda */ }
  registrarLink('colada ' + id + ' #' + n + (im ? ' ok' : ' NAO ACHOU'));
  if (!im) {
    vscode.window.setStatusBarMessage('$(warning) Canteiro: a imagem ' + n + ' só abre depois de enviada', 5000);
    return;
  }
  const dir = path.join(os.tmpdir(), 'canteiro-imagens');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cheio = path.join(dir, nomeSeguro(id) + '-imagem-' + n + '.' + im.ext);
  fs.writeFileSync(cheio, Buffer.from(im.dado, 'base64'), { mode: 0o600 });
  mostrarImagens(id, [cheio]);
}

// Caminho clicado no terminal: texto abre no editor (na linha, se vier :12),
// imagem na janelinha, o resto no programa padrao. Nome solto e procurado nas
// pastas que aparecem na tela logo acima (`perto`), depois na pasta da sessao
// e nas subpastas. Sem `id` (clique na propria janelinha) a imagem vai para o
// visualizador do Windows.
async function abrirCaminho(bruto, base, perto, id) {
  const achado = resolverCaminho(bruto, base, Array.isArray(perto) ? perto : []);
  registrarLink('caminho ' + JSON.stringify({ bruto, base, perto }) + ' -> ' + (achado ? achado.cheio : 'NAO ACHOU'));
  if (!achado) {
    vscode.window.setStatusBarMessage('$(warning) Canteiro: não achei ' + bruto, 5000);
    return;
  }
  const { cheio, linha, coluna } = achado;
  const pasta = fs.statSync(cheio).isDirectory();
  if (!pasta && id && ehImagem(cheio) && mostrarImagens(id, [cheio])) return;
  if (pasta || !ehTexto(cheio)) return abrirNoWindows(cheio);
  const opcoes = { preview: false };
  if (linha > 0) {
    const pos = new vscode.Position(linha - 1, Math.max(0, coluna - 1));
    opcoes.selection = new vscode.Range(pos, pos);
  }
  try {
    await vscode.window.showTextDocument(vscode.Uri.file(cheio), opcoes);
  } catch (_) {
    abrirNoWindows(cheio);   // binario com extensao de texto, arquivo travado...
  }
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
  for (const sufixo of ['.status.json', '.evento.json', '.imagem.json']) {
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
// ele usa quando fala ("o da Maria"), nao um codigo.
function sessoesVivas(todas = false) {
  const lista = [];
  for (const c of canteiros) {
    for (const g of c.guias || []) {
      if (!g.raiz) continue;
      for (const no of Arvore.sessoes(g.raiz)) {
        if (!todas && !sessoes.has(no.id)) continue;
        lista.push({
          id: no.id, num: no.num, nome: no.nome || g.nome || '', pasta: no.pasta || '',
          conversa: no.conversa || '', transcrito: no.transcrito || '',
          canteiro: c.nome || '', guia: g.nome || '',
          canteiroId: c.id, modelo: no.modelo, esforco: no.esforco,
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

// Sobe o claude de uma aba adormecida e digita quando ele para de desenhar a
// tela. ponytail: "pronto" = 2 s sem saida depois de algo sair, teto de 45 s;
// se o claude mudar a abertura, ler o relator em vez do silencio.
async function acordarEDigitar(no, texto, enter) {
  await abrirSessao(no.canteiroId, no.id, no.pasta, 120, 30, no.modelo, no.esforco,
    no.conversa || '', !!no.conversa, no.transcrito || '');
  await digitarQuandoPronto(no.id, texto, enter);
}

// Tambem e o que planta uma semente: a sessao nova sobe e o texto dela entra.
async function digitarQuandoPronto(id, texto, enter) {
  const s = sessoes.get(id);
  if (!s) return;
  const fim = Date.now() + 45000;
  let tamanho = -1, quieto = 0;
  while (Date.now() < fim && quieto < 2000) {
    await new Promise(r => setTimeout(r, 250));
    const agora = s.buffer.length;
    quieto = agora > 0 && agora === tamanho ? quieto + 250 : 0;
    tamanho = agora;
  }
  try {
    s.pty.write('\x1b[200~' + texto.replace(/\r?\n/g, '\r') + '\x1b[201~');
    if (enter) setTimeout(() => { try { s.pty.write('\r'); } catch (_) { /* saiu */ } }, 150);
  } catch (erro) {
    console.log('Canteiro: nao digitou na sessao acordada: ' + erro.message);
  }
}

// A Nina escreve estado\_entrada.json; aqui o texto entra no terminal da
// sessao como se ele tivesse digitado -- ele VE chegar e ve a sessao
// responder. O resultado volta em _entrada.ack.json, porque sem confirmacao
// ela ja disse "mandei" para sessao que nunca recebeu nada.
// Cada janela do VS Code roda o seu Canteiro, e todas vigiam o mesmo
// _entrada.json. Antes a primeira que lia apagava o pedido e respondia so com
// as sessoes DELA: com tres janelas abertas a Nina via um terco das sessoes, e
// pedido para sessao de outra janela voltava "nenhuma sessao casa".
// Agora: (1) cada janela publica as suas em _vivas-<pid>.json, e a Nina junta;
// (2) pedido feito por id so e atendido pela janela dona -- as outras nem
// apagam o arquivo nem respondem, para nao atropelar o ack da dona.
function publicarVivas() {
  if (!dirEstado) return;
  try {
    gravarAtomico('_vivas-' + process.pid + '.json', {
      pid: process.pid, quando: Date.now(),
      janela: (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath).join(' | '),
      // Para onde uma sessao de outra janela pode ir: os canteiros que aparecem nesta.
      canteiros: (estiloGlobal === 'guias' ? canteiros : naLista()).map(c => ({ id: c.id, nome: c.nome })),
      sessoes: sessoesVivas(), dormindo: sessoesVivas(true).filter(s => !sessoes.has(s.id)),
    });
  } catch (_) { /* proxima volta */ }
}
function apagarVivas() {
  if (!dirEstado) return;
  try { fs.unlinkSync(path.join(dirEstado, '_vivas-' + process.pid + '.json')); } catch (_) { /* ja saiu */ }
}

// O widget da mesa pede para ver uma sessao (`oque: 'focar'`, com `porId`): a
// aba do canteiro vem para a frente com ela na tela. A janela do VS Code quem
// levanta e o widget, abrindo a pasta que vai na resposta; so vai quando ha uma
// pasta so, porque abrir uma de varias criaria janela nova.
function mostrarDeFora(id) {
  const c = canteiroDe(donoDaSessao(id));
  if (!c) return { ok: false, erro: 'essa sessao nao esta em nenhum canteiro' };
  abrirCanteiro(contextoGlobal, c);
  enviar(estiloGlobal === 'guias' ? c.id : TODOS, { t: 'focarSessao', id });
  const pastas = vscode.workspace.workspaceFolders || [];
  return { ok: true, id, janela: pastas.length === 1 && !vscode.workspace.workspaceFile ? pastas[0].uri.fsPath : '' };
}

function atenderEntrada() {
  const arq = path.join(dirEstado, '_entrada.json');
  const pedido = lerJson(arq);
  if (!pedido) return;
  // Pedido por id de painel: so a janela que tem esse painel (vivo ou dormindo).
  // (`porId` vem da Nina; quem manda sem ele segue o jeito antigo.)
  if (pedido.porId && !sessoesVivas(true).some(s => s.id === pedido.alvo)) return;
  try { fs.unlinkSync(arq); } catch (_) { return; /* outra janela levou */ }
  const ack = dados => gravarAtomico('_entrada.ack.json',
    { pedido: pedido.id || '', quando: Date.now(), ...dados });

  if (pedido.oque === 'listar') return ack({ ok: true, sessoes: sessoesVivas() });
  if (pedido.oque === 'focar') return ack(mostrarDeFora(pedido.alvo));

  const texto = String(pedido.texto || '');
  if (!texto.trim()) return ack({ ok: false, erro: 'pedido sem texto' });

  const alvo = acharPorAlvo(sessoesVivas(), pedido.alvo || '');
  if (!alvo) {
    // Aba adormecida: o painel esta no canteiro, mas o claude dele nao subiu.
    // A Nina pediu (30/10): acorda como a sessao fixada e digita quando ela
    // estiver pronta. O ack sai ja; esperar o claude estoura o prazo dela.
    const dormindo = acharPorAlvo(sessoesVivas(true), pedido.alvo || '');
    if (dormindo && !dormindo.ambiguo) {
      // Mesmo freio da tela: a Nina tambem nao sobe sessao em rajada.
      const freio = podeSubir(iniciosNovas, Date.now(), sessoes.size,
        { teto: vscode.workspace.getConfiguration('canteiro').get('maxSessoes', 20) });
      if (!freio.ok) return ack({ ok: false, erro: 'Canteiro segurou: ' + freio.motivo });
      iniciosNovas.push(Date.now());
      void acordarEDigitar(dormindo, texto, pedido.enter !== false);
      return ack({ ok: true, acordou: true, id: dormindo.id, nome: dormindo.nome,
                   pasta: dormindo.pasta, conversa: dormindo.conversa,
                   transcrito: dormindo.transcrito });
    }
  }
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
        if (nome.startsWith('_muda-')) return mudanca && mudanca.atender(nome);
        const [id, tipo] = nome.split('.');
        const s = sessoes.get(id);
        if (!s) return;
        if (tipo === 'status') enviarStatus(id);
        else if (tipo === 'imagem') {
          const pedido = lerJson(path.join(dirEstado, nome));
          if (pedido && Array.isArray(pedido.caminhos)) mostrarImagens(id, pedido.caminhos);
        } else if (tipo === 'evento') {
          const ev = lerJson(path.join(dirEstado, nome));
          if (ev) {
            const mandar = () => enviar(s.canteiro, {
              t: 'evento', id, tipo: ev.tipo, mensagem: ev.mensagem || '',
              conversa: ev.conversa || '', transcrito: ev.transcrito || '',
              origem: ev.origem || '',
            });
            // Respondeu: le onde parou antes, para o aviso ja trazer a fala.
            if (ev.tipo === 'inicio') mandar();
            else {
              void atualizarResumo(id, ev.transcrito).then(mandar);
              void anotarEscritos(id, ev.transcrito);
            }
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

// ---------- onde parou, colheita, sementes, faxina ----------

function aTodas(msg) {
  for (const aba of abas.values()) if (aba.pronto) aba.painel.webview.postMessage(msg);
}

// Le so o fim do arquivo da conversa: 1 MB traz a ultima fala; o ultimo
// pedido seu pode estar antes de uma resposta longa, entao tenta ate 8 MB.
async function lerResumo(transcrito) {
  if (!transcrito) return null;
  let fd = null;
  try {
    fd = await fs.promises.open(transcrito, 'r');
    const { size } = await fd.stat();
    let r = null;
    for (const teto of [1 << 20, 8 << 20]) {
      const n = Math.min(size, teto);
      const buf = Buffer.alloc(n);
      await fd.read(buf, 0, n, size - n);
      r = resumoDaConversa(buf.toString('utf8'));
      if (r.pedido || n === size) break;
    }
    return r;
  } catch (_) {
    return null;   // conversa apagada ou ainda sem arquivo: sem linha de onde parou
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
}

async function atualizarResumo(id, transcrito) {
  const r = await lerResumo(transcrito);
  if (!r) return;
  resumos.set(id, r);
  aTodas({ t: 'resumo', id, ...r });
}

// Na subida: onde parou cada sessao guardada, uma de cada vez.
async function lerTodosOsResumos() {
  for (const c of canteiros) {
    for (const g of c.guias || []) {
      for (const no of Arvore.sessoes(g.raiz)) {
        if (!no.transcrito || resumos.has(no.id)) continue;
        const r = await lerResumo(no.transcrito);
        if (r) resumos.set(no.id, r);
      }
    }
  }
  aTodas({ t: 'resumos', mapa: Object.fromEntries(resumos) });
}

// Mesma conta no webview: a semente e da pasta, nao da guia.
const chavePasta = p => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const caderno = () => contextoGlobal.workspaceState.get(CHAVE_CADERNO, []);
const sementes = () => contextoGlobal.workspaceState.get(CHAVE_SEMENTES, {});
const colheita = () => ({ t: 'colheita', caderno: caderno(), sementes: sementes() });

async function mudarColheita(novoCaderno, novasSementes) {
  // ponytail: guarda as 300 colhidas mais recentes; o /resume do claude acha as outras.
  if (novoCaderno) await contextoGlobal.workspaceState.update(CHAVE_CADERNO, novoCaderno.slice(-300));
  if (novasSementes) await contextoGlobal.workspaceState.update(CHAVE_SEMENTES, novasSementes);
  aTodas(colheita());
}

// ---------- arquivos de contexto (contexto.js) ----------

const CHAVE_CONTEXTO = 'canteiro.contexto';
let contexto_ = null;

const pastasAbertas = () => [...new Set(naLista().flatMap(c => (c.guias || []).map(g => g.pasta)).filter(Boolean))];

// Uma lista por pasta aberta na lateral.
function mensagemContexto() {
  const pastas = {};
  if (contexto_) for (const p of pastasAbertas()) pastas[p] = contexto_.lista(path.resolve(p));
  return { t: 'contexto', pronto: !!(contexto_ && contexto_.pronto), pastas };
}

// Chamada tambem a cada salvamento: pasta aberta ou fechada muda o que vigiar.
function ligarContexto() {
  const casa = os.homedir();
  const cofres = Ctx.cofresDoObsidian(casa);
  const raizes = Ctx.raizesUnicas([
    ...pastasAbertas(), path.join(casa, '.claude'),
  ].filter(p => fs.existsSync(p)), casa);
  const chave = raizes.join('\n');
  if (contexto_ && contexto_.chave === chave) return;
  const antes = contexto_ && contexto_.estado;
  if (contexto_) contexto_.parar();
  const guarda = (contextoGlobal.storageUri || contextoGlobal.globalStorageUri).fsPath;
  contexto_ = new Ctx.Contexto({
    raizes, cofres, casa, dirCopias: path.join(guarda, 'contexto'),
    estado: antes || contextoGlobal.workspaceState.get(CHAVE_CONTEXTO, null),
    mudou: estado => {
      void contextoGlobal.workspaceState.update(CHAVE_CONTEXTO, estado);
      aTodas(mensagemContexto());
    },
  });
  contexto_.chave = chave;
  contexto_.iniciar().catch(e => console.error('Canteiro: contexto: ' + e.message));
}

// A conversa terminou de responder: os arquivos que ela escreveu entram na pasta dela.
async function anotarEscritos(id, transcrito) {
  if (!contexto_ || !transcrito) return;
  const g = canteiros.flatMap(c => c.guias || []).find(x => x.raiz && Arvore.achar(x.raiz, id));
  if (!g || !g.pasta) return;
  let fd = null;
  try {
    fd = await fs.promises.open(transcrito, 'r');
    const { size } = await fd.stat();
    const n = Math.min(size, 8 << 20);
    const buf = Buffer.alloc(n);
    await fd.read(buf, 0, n, size - n);
    contexto_.anotarTrabalho(path.resolve(g.pasta), Ctx.escritosNaConversa(buf.toString('utf8')));
  } catch (_) { /* conversa sem arquivo ainda */ } finally {
    if (fd) await fd.close().catch(() => {});
  }
}

async function abrirContexto(p, como) {
  const item = contexto_ && contexto_.estado.itens[p];
  if (!contexto_ || !(item || contexto_.conhecidos.has(p))) return;
  const nome = path.basename(p);
  try {
    if (item && item.acao === 'lote') {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.dirname(p)));
    } else if (!fs.existsSync(p)) {
      vscode.window.showInformationMessage('Canteiro: este arquivo foi apagado: ' + p);
    } else if (como === 'obsidian') {
      const url = 'obsidian://open?path=' + encodeURIComponent(p);
      if (process.platform === 'darwin') cp.execFile('open', [url], () => {});
      else await vscode.env.openExternal(vscode.Uri.parse(url, true));
    } else if (como === 'mudou') {
      await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(contexto_.copia(p, 'base')), vscode.Uri.file(p),
        nome + ': o que mudou', { preview: false });
    } else if (como !== 'editar' && /\.md$/i.test(p)) {
      await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(p), 'vscode.markdown.preview.editor', { preview: false });
    } else {
      await vscode.window.showTextDocument(vscode.Uri.file(p), { preview: false });
    }
  } catch (erro) {
    vscode.window.showErrorMessage('Canteiro: não abriu ' + nome + ': ' + erro.message);
    return;
  }
  contexto_.visto(p);
}

// Canteiros na tela agora: os da aba unica, ou os que tem aba propria.
const estaNaTela = c => (estiloGlobal === 'guias' ? abas.has(c.id) : !!c.naLista);

function paradasParaFaxina() {
  const dias = vscode.workspace.getConfiguration('canteiro').get('paradaDias', 7);
  const agora = Date.now();
  const lista = [];
  for (const c of canteiros.filter(estaNaTela)) {
    for (const g of c.guias || []) {
      for (const no of Arvore.sessoes(g.raiz)) {
        const d = Arvore.parada(no, (resumos.get(no.id) || {}).pedido, agora, dias);
        if (d) lista.push({ id: no.id, canteiro: c.id, rotulo: no.nome || g.nome || path.basename(no.pasta), dias: d });
      }
    }
  }
  return lista.sort((a, b) => b.dias - a.dias);
}

let faxinando = false;

// Sexta: oferece; pelo comando: abre direto. Uma lista do VS Code com tudo
// marcado; voce desmarca o que quer manter.
async function faxina(perguntar) {
  if (faxinando) return;
  faxinando = true;
  try {
    const plano = planoDaFaxina(canteiros);
    const paradas = paradasParaFaxina();
    const total = plano.vazios.length + plano.repetidos.length + paradas.length;
    if (perguntar) {
      await contextoGlobal.workspaceState.update(CHAVE_FAXINA, dataLocal(new Date()));
      if (!total) return;
      const r = await vscode.window.showInformationMessage(
        'Canteiro · Faxina de sexta: ' + total + ' coisas para limpar, uns 2 minutos.', 'Abrir faxina', 'Agora não');
      if (r !== 'Abrir faxina') return;
    } else if (!total) {
      vscode.window.showInformationMessage('Canteiro · Faxina: nada para limpar agora.');
      return;
    }
    const sep = label => ({ label, kind: vscode.QuickPickItemKind.Separator });
    const itens = [];
    if (plano.vazios.length) {
      itens.push(sep('Canteiros vazios · apagar'),
        ...plano.vazios.map(c => ({ label: '$(trash) ' + c.nome, picked: true, vazio: c.id })));
    }
    if (plano.repetidos.length) {
      itens.push(sep('Nomes repetidos · juntar num só'),
        ...plano.repetidos.map(r => ({ label: '$(merge) ' + r.nome + ' × ' + r.ids.length, description: r.pastas + ' pastas juntas', picked: true, juntar: r.ids })));
    }
    if (paradas.length) {
      itens.push(sep('Conversas paradas · colher (voltam pelo caderno, em Paradas)'),
        ...paradas.map(p => ({ label: '$(check) ' + p.rotulo, description: p.dias + ' dias sem você', picked: true, colher: p })));
    }
    const escolha = await vscode.window.showQuickPick(itens, {
      canPickMany: true, title: 'Faxina de sexta',
      placeHolder: 'Tudo já vem marcado: desmarque o que quer manter e aperte Enter. Nenhuma conversa é apagada.',
    });
    if (escolha && escolha.length) aplicarFaxina(escolha);
  } finally {
    faxinando = false;
  }
}

function aplicarFaxina(escolha) {
  const apagar = new Set(escolha.filter(i => i.vazio).map(i => i.vazio));
  for (const id of apagar) {
    const aba = abas.get(id);
    if (aba) aba.painel.dispose();
  }
  canteiros = canteiros.filter(c => !apagar.has(c.id));
  const ficaram = new Set();
  for (const i of escolha.filter(x => x.juntar)) {
    const r = juntarCanteiros(canteiros, i.juntar);
    canteiros = r.canteiros;
    for (const [de, para] of r.para) {
      remapa.set(de, para);
      // As sessoes da aba que sai seguem no servidor e voltam na de quem ficou.
      const aba = abas.get(de);
      if (aba) aba.painel.dispose();
    }
    if (r.alvo) ficaram.add(r.alvo.id);
  }
  for (const s of sessoes.values()) if (remapa.has(s.canteiro)) s.canteiro = remapa.get(s.canteiro);
  void salvar();
  atualizarTodos();
  for (const id of ficaram) postarEstado(id);
  // Colher fica com a tela: ela fecha o painel e guarda no caderno.
  const porAba = new Map();
  for (const i of escolha.filter(x => x.colher)) {
    const dono = remapa.get(i.colher.canteiro) || i.colher.canteiro;
    const k = abas.has(dono) ? dono : TODOS;
    porAba.set(k, [...(porAba.get(k) || []), i.colher.id]);
  }
  for (const [k, ids] of porAba) enviar(k, { t: 'colher', ids });
}

function talvezFaxina() {
  if (horaDaFaxina(new Date(), contextoGlobal.workspaceState.get(CHAVE_FAXINA, ''))) void faxina(true);
}

// ---------- estado ----------

// A aba do VS Code nao aceita CSS nosso: piscar e trocar o proprio titulo.
// Marca some quando o webview avisa que nao ha mais sessao sem ler.
const piscando = new Map();          // canteiroId -> timer

function piscarAba(id, tipo) {
  clearInterval(piscando.get(id));
  piscando.delete(id);
  const nome = () => {
    if (id === TODOS) return TITULO_TODOS;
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

// Canteiro dono de uma sessao ou de uma guia, pelo estado salvo.
function donoDaSessao(sessaoId) {
  const c = canteiros.find(x => (x.guias || []).some(g => g.raiz && Arvore.achar(g.raiz, sessaoId)));
  return c ? c.id : null;
}

function donoDaGuia(guiaId) {
  const c = canteiros.find(x => (x.guias || []).some(g => g.id === guiaId));
  return c ? c.id : null;
}

// A aba unica recebe as guias dos canteiros que estao nela (naLista) numa
// lista so, cada uma marcada com o canteiro dela; ao salvar, a marca devolve
// cada uma ao dono. Canteiro fora da lista nao aparece e nao e tocado: em 30/10
// mostrar todos reabriu canteiros fechados e subiu 16 claude de uma vez.
const naLista = () => canteiros.filter(c => c.naLista);

function estadoTodos() {
  return {
    t: 'estado', canteiroId: TODOS, estilo: estiloGlobal, guiaAtiva: ativaTodos,
    pips: Pip.abertas(),
    larguraLateral: contextoGlobal.globalState.get(CHAVE_LARGURA, 0),
    guias: naLista().flatMap(c => (c.guias || []).map(g => ({ ...g, canteiro: c.id }))),
    canteiros: naLista().map(c => ({ id: c.id, nome: c.nome, aberto: c.listaAberta !== false })),
  };
}

function distribuirGuias(guias) {
  const lista = naLista();
  const primeiro = lista[0] && lista[0].id;
  // A tela pode salvar antes de saber que a faxina juntou canteiros.
  const dono = g => remapa.get(g.canteiro) || g.canteiro;
  for (const c of lista) {
    c.guias = guias.filter(g => (lista.some(x => x.id === dono(g)) ? dono(g) : primeiro) === c.id);
  }
}

// Canteiro sai da aba unica: as sessoes dele soltam da tela e seguem no
// servidor, como ao fechar a aba de um canteiro.
function tirarDaLista(canteiroId) {
  const c = canteiroDe(canteiroId);
  if (!c) return;
  c.naLista = false;
  for (const [id, s] of [...sessoes]) {
    if (donoDaSessao(id) !== c.id) continue;
    if (s.pty.desligar) s.pty.desligar();
    sessoes.delete(id);
  }
}

// Canteiro novo, renomeado ou apagado: a aba unica redesenha com a lista nova.
function atualizarTodos() {
  postarEstado(TODOS);
}

// Todo estado sai numerado e a tela devolve o numero ao salvar. Um 'salvar' que
// saiu dela antes de o estado novo chegar traria de volta a sessao que acabou
// de mudar de canteiro (ou apagaria a que acabou de entrar): esse e ignorado.
// manter: a tela continua mostrando o que voce estava olhando.
function postarEstado(id, manter = false) {
  const aba = abas.get(id);
  if (!aba || !aba.pronto) return;
  aba.versao = (aba.versao || 0) + 1;
  const estado = id === TODOS ? { ...estadoTodos(), ...extrasDoEstado() } : estadoDoCanteiro(canteiroDe(id));
  aba.painel.webview.postMessage({ ...estado, v: aba.versao, manter });
}

function estadoDoCanteiro(c) {
  return { t: 'estado', canteiroId: c.id, guias: c.guias, guiaAtiva: c.guiaAtiva, estilo: 'guias', pips: Pip.abertas(), ...extrasDoEstado() };
}

// Estilo guias: a pasta sai da aba de um canteiro e entra na do outro. Os
// processos seguem vivos; a aba de destino reanexa quando desenhar a pasta.
// `caiu` ({ alvo, antes }) so vem do arrasto entre barras: a pasta entra no
// lugar onde o mouse soltou e fica a pasta da vez, que e para ela que voce
// esta olhando. Pelo clique direito nao ha onde: entra no fim e o destino
// continua mostrando o que mostrava.
function moverGuiaDeCanteiro(origem, destino, guiaId, caiu = null) {
  const g = (origem.guias || []).find(x => x.id === guiaId);
  if (!g) return;
  origem.guias = origem.guias.filter(x => x !== g);
  if (origem.guiaAtiva === guiaId) origem.guiaAtiva = origem.guias[0] ? origem.guias[0].id : null;
  destino.guias = [...(destino.guias || []), g];
  if (caiu) {
    if (caiu.alvo) destino.guias = Arvore.reordenar(destino.guias, guiaId, caiu.alvo, !!caiu.antes);
    destino.guiaAtiva = guiaId;
  }
  for (const no of Arvore.sessoes(g.raiz)) {
    const s = sessoes.get(no.id);
    if (s) s.canteiro = destino.id;
  }
  void salvar();
  for (const c of [origem, destino]) postarEstado(c.id);
}

// Estilo guias: uma sessao so sai da aba de um canteiro e entra na do outro,
// viva. `onde` ({ guia, alvo, zona }) vem do arrasto, e ai o destino mostra a
// sessao; pelo clique direito ela vira pasta propria no fim e ele nao muda.
function moverSessaoDeCanteiro(origem, destino, id, onde = null) {
  const tirada = Arvore.tirarSessao(origem.guias || [], id);
  if (!tirada) return;
  origem.guias = tirada.guias;
  if (!origem.guias.some(g => g.id === origem.guiaAtiva)) origem.guiaAtiva = origem.guias[0] ? origem.guias[0].id : null;
  destino.guias = [...(destino.guias || [])];
  const g = Arvore.porSessao(destino.guias, tirada, onde || {});
  if (onde || !destino.guiaAtiva) destino.guiaAtiva = g.id;
  const s = sessoes.get(id);
  if (s) s.canteiro = destino.id;
  void salvar();
  for (const c of [origem, destino]) postarEstado(c.id);
  if (onde) enviar(destino.id, { t: 'focarSessao', id });
}

// ---------- sessao mudando de janela do VS Code (mudanca.js) ----------

let mudanca = null;

const nomeDaJanela = j => path.basename(String(j.janela || '').split(' | ')[0]) || 'sem pasta';

function ligarMudanca() {
  mudanca = Mudanca.criar({
    dir: dirEstado, pid: process.pid,
    copia: copiaDaSessao, receber: receberDeFora, soltar: soltarParaFora,
    avisar: texto => vscode.window.showWarningMessage('Canteiro: ' + texto),
  });
}

function copiaDaSessao(id) {
  for (const c of canteiros) {
    for (const g of c.guias || []) {
      const achado = g.raiz && Arvore.achar(g.raiz, id);
      if (achado) return { no: achado.no, de: { nome: g.nome, pasta: g.pasta } };
    }
  }
  return null;
}

// Guarda aqui a sessao que veio de outra janela. Devolve se ficou guardada; so
// com isso a outra solta a dela.
function receberDeFora({ id, sessao, canteiro, onde }) {
  if (donoDaSessao(id)) return true;
  const destino = canteiroDe(canteiro);
  if (!destino || !sessao || !Arvore.valida(sessao.no) || sessao.no.tipo !== 'sessao' || sessao.no.id !== id) return false;
  // O numero e de cada janela; a janela flutuante ficou na outra.
  const { num, flutuando, pedido, ...no } = sessao.no;
  no.usada = Date.now();
  destino.guias = [...(destino.guias || [])];
  const g = Arvore.porSessao(destino.guias, { no, de: sessao.de, vazia: false }, onde || {});
  g.aberta = true;
  destino.listaAberta = true;
  if (estiloGlobal !== 'guias') destino.naLista = true;
  if (onde || !destino.guiaAtiva) destino.guiaAtiva = g.id;
  proximoNumero = numerar(canteiros, numeros, proximoNumero).proximo;
  void salvar();
  const aba = estiloGlobal === 'guias' ? destino.id : TODOS;
  postarEstado(aba, true);
  if (onde) enviar(aba, { t: 'focarSessao', id });
  void atualizarResumo(id, no.transcrito);
  return true;
}

// Ja mora na outra janela: sai desta sem encostar no claude, que segue no servidor.
function soltarParaFora(id) {
  const origem = canteiroDe(donoDaSessao(id));
  if (!origem) return;
  origem.guias = Arvore.tirarSessao(origem.guias, id).guias;
  if (!origem.guias.some(g => g.id === origem.guiaAtiva)) origem.guiaAtiva = origem.guias[0] ? origem.guias[0].id : null;
  if (ditado && ditado.id === id) pararDitado();
  const s = sessoes.get(id);
  sessoes.delete(id);
  if (s && s.pty.desligar) s.pty.desligar();
  if (Pip.abertas().includes(id)) Pip.fechar(id);
  void salvar();
  postarEstado(estiloGlobal === 'guias' ? origem.id : TODOS, true);
}

function extrasDoEstado() {
  return {
    modelos: LISTA_MODELOS, buildWindows: Number(os.release().split('.')[2]) || 0,
    som: vscode.workspace.getConfiguration('canteiro').get('som', true),
    paradaDias: vscode.workspace.getConfiguration('canteiro').get('paradaDias', 7),
  };
}

// Guarda nos dois lugares: no armazenamento do VS Code e num arquivo. Se um
// deles se perder (janela fechada de supetao, perfil novo), o outro traz tudo
// de volta. O arquivo e gravado por cima de um .tmp para nao ficar pela metade.
function salvar() {
  const estado = { versao: 3, quando: Date.now(), proximoNumero, canteiros };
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
  // Na aba unica todo canteiro cai nela.
  const aba = abas.get(canteiroId) || abas.get(TODOS);
  if (!aba) return;
  if (!aba.pronto) {
    aba.fila.push(msg);
    return;
  }
  aba.painel.webview.postMessage(msg);
}

// Trecho selecionado no editor vira @arquivo#L5-10 no prompt da sessao em foco.
function citarNoPrompt() {
  const ed = vscode.window.activeTextEditor;
  if (!ed || ed.document.uri.scheme !== 'file') return;
  const s = emFoco && sessoes.get(emFoco);
  if (!s) return vscode.window.showWarningMessage('Canteiro: clique primeiro na sessão que vai receber o trecho.');
  const g = canteiros.flatMap(c => c.guias || []).find(q => q.raiz && Arvore.achar(q.raiz, emFoco));
  const no = g && Arvore.achar(g.raiz, emFoco);
  s.pty.write('\x1b[200~' + Editor.citacao(ed, no && (no.pasta || g.pasta)) + '\x1b[201~');
  vscode.window.setStatusBarMessage('$(check) Canteiro: trecho no prompt', 3000);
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
    'img-src data:',   // a janelinha de imagem recebe a imagem como data: URI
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
<script nonce="${nonce}" src="${uri('prompt.js')}"></script>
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
  const unica = canteiro.id === TODOS;
  abas.set(canteiro.id, { painel, pronto: false, fila: [] });
  if (!unica) marcarAberto(canteiro.id, true);

  painel.webview.onDidReceiveMessage(async msg => {
    const c = unica ? null : canteiroDe(canteiro.id);
    if (!unica && !c) return;
    // Dono da sessao: o canteiro da aba, ou, na aba unica, o da guia dela.
    const dono = id => (unica ? donoDaSessao(id) || TODOS : c.id);
    switch (msg.t) {
      case 'pronto': {
        const aba = abas.get(canteiro.id);
        aba.pronto = true;
        postarEstado(canteiro.id);
        const pendentes = aba.fila;
        aba.fila = [];
        pendentes.forEach(m => aba.painel.webview.postMessage(m));
        if (ditado && !ditado.parando) aba.painel.webview.postMessage({ t: 'ditado', id: ditado.id });
        aba.painel.webview.postMessage(colheita());
        ligarContexto();
        aba.painel.webview.postMessage(mensagemContexto());
        aba.painel.webview.postMessage({ t: 'resumos', mapa: Object.fromEntries(resumos) });
        break;
      }
      case 'contextoAbrir':
        await abrirContexto(String(msg.caminho || ''), msg.como);
        break;
      case 'contextoVisto':
        if (contexto_ && msg.pasta) contexto_.visto('', path.resolve(String(msg.pasta)));
        break;
      case 'colhido':
        if (msg.registro && msg.registro.id) {
          await mudarColheita([...caderno().filter(r => r.id !== msg.registro.id), { ...msg.registro, quando: Date.now() }]);
        }
        break;
      case 'retomado':
        await mudarColheita(caderno().filter(r => r.id !== msg.id));
        break;
      case 'semente': {
        const mapa = { ...sementes() };
        const k = chavePasta(msg.pasta);
        const lista = (mapa[k] || []).filter(x => x.id !== msg.remover);
        const texto = String(msg.texto || '').trim().slice(0, 500);
        if (texto) lista.push({ id: novoId(), texto, quando: Date.now() });
        if (lista.length) mapa[k] = lista;
        else delete mapa[k];
        await mudarColheita(null, mapa);
        break;
      }
      case 'ditarCampo':
        alternarDitado('campo', canteiro.id);
        break;
      case 'pararDitado':
        if (ditado && ditado.campo) pararDitado(true);
        break;
      case 'salvar': {
        if (msg.v !== (abas.get(canteiro.id) || {}).versao) break;   // ver postarEstado
        if (unica) {
          distribuirGuias(msg.guias);
          ligarContexto();
          ativaTodos = msg.guiaAtiva;
          void contextoGlobal.workspaceState.update(CHAVE_ATIVA_TODOS, ativaTodos);
        } else {
          c.guias = msg.guias;
          c.guiaAtiva = msg.guiaAtiva;
        }
        const r = numerar(unica ? canteiros : [c], numeros, proximoNumero);
        proximoNumero = r.proximo;
        if (r.mudou) enviar(canteiro.id, { t: 'numeros', mapa: Object.fromEntries(numeros) });
        await salvar();
        break;
      }
      case 'abrir': {
        // Freio: tela pedindo sessao nova demais de uma vez fica segurada
        // ate voce clicar nela (ver freioAbrir).
        if (!sessoes.has(msg.id)) {
          const teto = vscode.workspace.getConfiguration('canteiro').get('maxSessoes', 20);
          if (msg.clique && await liberarVaga(msg.id, teto)) {
            iniciosNovas.push(Date.now());   // o servidor ainda confere o teto
          } else {
            const r = await freioAbrir({
              id: msg.id, inicios: iniciosNovas, vivas: sessoes.size, teto,
              perguntarVivas: Cliente.vivas,
            });
            if (!r.ok) {
              enviar(canteiro.id, { t: 'segurada', id: msg.id, motivo: r.motivo, cheio: !!r.cheio });
              break;
            }
          }
        }
        const nova = !sessoes.has(msg.id);
        const subindo = abrirSessao(dono(msg.id), msg.id, msg.cwd, msg.cols, msg.rows, msg.modelo, msg.esforco,
          msg.conversa, msg.retomar, msg.transcrito);
        // Semente plantada: o texto dela e o primeiro pedido da sessao nova.
        if (nova && msg.pedido) void subindo.then(() => digitarQuandoPronto(msg.id, String(msg.pedido), true));
        break;
      }
      case 'foco':
        emFoco = msg.id;
        break;
      case 'entrada': {
        emFoco = msg.id;
        const s = sessoes.get(msg.id);
        if (s) s.pty.write(msg.dados);
        // Enter (Shift+Enter chega como ESC+Enter) na sessao do ditado: enviou, desliga.
        if (ditado && ditado.id === msg.id && msg.dados === '\r') pararDitado(true);
        break;
      }
      // Marcar texto no campo do prompt: o claude copia o trecho sozinho e
      // apagaria o que voce tinha copiado para colar por cima. Guarda quando o
      // botao desce e devolve quando a copia dele aparece. So texto.
      case 'guardarCopia':
        // Segundo clique do duplo: o claude ja pode ter copiado; vale a primeira leitura.
        if (!copiaSua || Date.now() - copiaQuando > 1000) copiaSua = vscode.env.clipboard.readText();
        copiaQuando = Date.now();
        break;
      case 'devolverCopia': {
        const minha = copiaSua;
        const antes = minha ? await minha : '';
        if (!antes || antes === msg.texto) break;
        // Ate o fim do prazo, mesmo depois de devolver: ele pode copiar de novo.
        for (const fim = Date.now() + 2500; Date.now() < fim && copiaSua === minha;) {
          if (await vscode.env.clipboard.readText() === msg.texto && copiaSua === minha) {
            await vscode.env.clipboard.writeText(antes);
          }
          await new Promise(r => setTimeout(r, 60));
        }
        break;
      }
      case 'copiaDeAntes':   // colou antes da devolucao
        painel.webview.postMessage({ t: 'copiaDeAntes', id: msg.id, texto: copiaSua ? await copiaSua : '' });
        break;
      case 'copiarCampo':
        copiaSua = null;   // agora e voce copiando: nao devolver a antiga
        if (msg.texto) await vscode.env.clipboard.writeText(msg.texto);
        break;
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
        if (pasta) enviar(canteiro.id, { t: 'novaGuia', pasta, canteiro: msg.canteiro });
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
      case 'anexar': {
        const pasta = msg.pasta && fs.existsSync(msg.pasta) ? vscode.Uri.file(msg.pasta) : undefined;
        const uris = await vscode.window.showOpenDialog({
          canSelectMany: true, openLabel: 'Anexar', title: 'Anexar ao prompt', defaultUri: pasta,
        });
        if (uris && uris.length) colarCaminhos(msg.id, uris.map(u => u.fsPath));
        enviar(canteiro.id, { t: 'focar', id: msg.id });
        break;
      }
      case 'ditar':
        alternarDitado(msg.id);
        break;
      case 'soltarCaminhos':
        colarCaminhos(msg.id, (msg.caminhos || []).filter(c => fs.existsSync(c)));
        break;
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
        void abrirSessao(dono(msg.id), msg.id, msg.cwd, msg.cols, msg.rows, msg.modelo, msg.esforco, '', false, '');
        break;
      case 'avisar': {
        if (!vscode.workspace.getConfiguration('canteiro').get('avisos', true)) break;
        const atencao = msg.tipo === 'atencao';
        const onde = (canteiroDe(dono(msg.id)) || { nome: TITULO_TODOS }).nome + ' · ' + msg.titulo;
        // O aviso conta como terminou: a ultima fala do claude (lida no evento).
        const fala = (resumos.get(msg.id) || {}).fala || '';
        const motivo = fala || msg.mensagem || '';
        const texto = atencao
          ? `${onde} está esperando você${motivo ? ': ' + motivo : ''}`
          : `${onde} terminou${fala ? ': ' + fala : ' de responder'}`;
        const mostrar = atencao ? 'showWarningMessage' : 'showInformationMessage';
        vscode.window[mostrar]('Canteiro · ' + texto, 'Abrir', 'Colher').then(r => {
          if (r === 'Colher') return enviar(canteiro.id, { t: 'colher', ids: [msg.id] });
          const aba = abas.get(canteiro.id);
          if (r !== 'Abrir' || !aba) return;
          aba.painel.reveal();
          enviar(canteiro.id, { t: 'focarSessao', id: msg.id });
        });
        break;
      }
      // PiP: janela propria, fora do VS Code, so com esta sessao.
      case 'flutuar': {
        if (!sessoes.has(msg.id)) {
          vscode.window.showInformationMessage('Canteiro: esta sessao ainda nao subiu.');
          enviar(canteiro.id, { t: 'pipFechou', id: msg.id });
          break;
        }
        try {
          await Pip.abrir(msg.id, {
            raiz: contexto.extensionPath,
            media: path.join(contexto.extensionPath, 'media'),
            nome: () => msg.nome || 'sessao',
            buffer: id => (sessoes.get(id) || {}).buffer || '',
            entrada: (id, dados) => {
              const r = sessoes.get(id);
              if (r) r.pty.write(dados);
              if (ditado && ditado.id === id && dados === '\r') pararDitado(true);
            },
            ditar: id => alternarDitado(id),
            ditando: id => !!ditado && !ditado.parando && ditado.id === id,
            caminhos: (id, lista) => colarCaminhos(id, lista.filter(c => fs.existsSync(c))),
            arquivo: (id, nome, bytes) => {
              const destino = sessoes.has(id) && gravarSolto(nome, bytes.toString('base64'));
              if (destino) colarCaminhos(id, [destino]);
              return !!destino;
            },
            tamanho: (id, cols, rows) => {
              const r = sessoes.get(id);
              if (r) { try { r.pty.resize(cols, rows); } catch (_) { /* saindo */ } }
            },
            fechou: id => enviar(donoDaSessao(id) || canteiro.id, { t: 'pipFechou', id }),
            falhou: erro => vscode.window.showErrorMessage(
              'Canteiro: a janela flutuante nao abriu (' + erro.message + ').' + (process.platform === 'win32' ? ' Precisa de Python com pywebview.'
                : process.platform === 'linux' ? ' Precisa dos pacotes python3-gi e gir1.2-webkit2-4.1.' : '')),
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
        piscarAba(canteiro.id, msg.tipo || '');
        break;
      case 'renomear':
        await renomear(unica ? msg.canteiro : c.id);
        break;
      case 'larguraLateral':
        if (Number.isFinite(msg.largura)) await contextoGlobal.globalState.update(CHAVE_LARGURA, msg.largura);
        break;
      case 'estilo':
        await trocarEstilo(contexto, msg.estilo);
        break;
      case 'grupo': {
        const alvo = canteiroDe(msg.canteiro);
        if (alvo) {
          alvo.listaAberta = !!msg.aberto;
          await salvar();
        }
        break;
      }
      case 'novoCanteiro':
        await novoCanteiro(contexto);
        break;
      case 'moverGuia': {
        if (unica) break;
        const g = (c.guias || []).find(x => x.id === msg.guia);
        const outros = canteiros.filter(x => x.id !== c.id);
        if (!g) break;
        if (!outros.length) {
          vscode.window.showInformationMessage('Canteiro: não há outro canteiro. Crie um com "Novo canteiro".');
          break;
        }
        const escolha = await vscode.window.showQuickPick(
          outros.map(x => ({ label: '$(layout) ' + x.nome, description: `${(x.guias || []).length} pasta(s)`, id: x.id })),
          { placeHolder: 'Mover a pasta "' + g.nome + '" para qual canteiro?' });
        const destino = escolha && canteiroDe(escolha.id);
        if (destino) moverGuiaDeCanteiro(c, destino, g.id);
        break;
      }
      case 'receberGuia': {
        // Pasta arrastada da barra de outro canteiro (as duas abas a vista no
        // editor dividido). Esta aba e o destino; a origem sai do estado.
        if (unica) break;
        const origem = canteiroDe(donoDaGuia(msg.guia));
        if (!origem || origem.id === c.id) break;
        moverGuiaDeCanteiro(origem, c, msg.guia, { alvo: msg.alvo, antes: msg.antes });
        break;
      }
      case 'moverSessao': {
        const origem = canteiroDe(donoDaSessao(msg.id));
        if (!origem) break;
        // Na aba unica so os canteiros que estao nela: noutro a sessao sumiria.
        const outros = (unica ? naLista() : canteiros).filter(x => x.id !== origem.id);
        const itens = outros.map(x => ({ label: '$(layout) ' + x.nome, description: `${(x.guias || []).length} pasta(s)`, id: x.id }));
        for (const j of mudanca ? mudanca.janelas() : []) {
          if (!j.canteiros.length) continue;
          itens.push({ label: 'Janela ' + nomeDaJanela(j), kind: vscode.QuickPickItemKind.Separator },
            ...j.canteiros.map(x => ({ label: '$(empty-window) ' + x.nome, description: 'janela ' + nomeDaJanela(j), id: x.id, janela: j.pid })));
        }
        if (!itens.length) {
          vscode.window.showInformationMessage('Canteiro: não há outro canteiro, nem nesta janela nem em outra. Crie um com "Novo canteiro".');
          break;
        }
        const escolha = await vscode.window.showQuickPick(itens,
          { placeHolder: 'Mover esta sessão para qual canteiro?', matchOnDescription: true });
        if (escolha && escolha.janela) {
          mudanca.levar(msg.id, escolha.janela, escolha.id);
          break;
        }
        const destino = escolha && canteiroDe(escolha.id);
        if (!destino) break;
        if (unica) enviar(TODOS, { t: 'levarSessao', id: msg.id, canteiro: destino.id });
        else moverSessaoDeCanteiro(origem, destino, msg.id);
        break;
      }
      case 'receberSessao': {
        // Sessao arrastada de outra aba ou de outra janela; esta e o destino.
        const origem = canteiroDe(donoDaSessao(msg.id));
        if (!origem) {   // de outra janela do VS Code
          const alvo = unica ? donoDaGuia(msg.guia) || msg.canteiro : c.id;
          if (mudanca && alvo) mudanca.pedir(msg.id, alvo, { guia: msg.guia, alvo: msg.alvo, zona: msg.zona });
          break;
        }
        if (unica || origem.id === c.id) break;
        moverSessaoDeCanteiro(origem, c, msg.id, { guia: msg.guia, alvo: msg.alvo, zona: msg.zona });
        break;
      }
      case 'ordemCanteiros':
        canteiros = reordenarNoLugar(canteiros, msg.ids || []);
        await salvar();
        break;
      case 'tirarDaLista':
        tirarDaLista(msg.canteiro);
        await salvar();
        atualizarTodos();
        break;
      case 'abrirCaminho':
        await abrirCaminho(msg.caminho, msg.base, msg.perto, msg.id);
        break;
      case 'abrirColada':
        if (Number.isInteger(msg.n)) await abrirColada(msg.id, msg.n);
        break;
      case 'abrirLink':
        // So http(s) e sem espaco/controle: vai como argumento para o Windows.
        registrarLink('link ' + msg.url);
        if (/^https?:\/\/[^\s"]+$/i.test(msg.url || '')) abrirNoWindows(msg.url);
        break;
      case 'diag':
        registrarLink('clique ' + JSON.stringify(msg.info));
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
    if (!unica) marcarAberto(canteiro.id, false);
    for (const [id, s] of [...sessoes]) {
      // A aba unica mostrava as sessoes de todo canteiro sem aba propria.
      if (unica ? abas.has(s.canteiro) : s.canteiro !== canteiro.id) continue;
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
  if (estiloGlobal !== 'guias') {
    if (canteiro && !canteiro.naLista) {
      canteiro.naLista = true;
      void salvar();
      atualizarTodos();
    }
    return abrirTodos(contexto);
  }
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

// A aba unica dos estilos de lista: todos os canteiros dentro dela.
function abrirTodos(contexto) {
  const aberta = abas.get(TODOS);
  if (aberta) {
    aberta.painel.reveal();
    return aberta.painel;
  }
  fecharAbasAdormecidas(TITULO_TODOS);
  const painel = vscode.window.createWebviewPanel(
    TIPO_PAINEL, TITULO_TODOS, vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(contexto.extensionUri, 'media')],
    }
  );
  montar(contexto, { id: TODOS, nome: TITULO_TODOS }, painel);
  return painel;
}

// Guias <-> lista troca as abas: fecha as de um jeito e abre as do outro. As
// sessoes seguem no servidor e voltam inteiras, como num reload.
async function trocarEstilo(contexto, novo) {
  if (!['guias', 'lateral', 'empilhado'].includes(novo)) return;
  const antes = estiloGlobal;
  estiloGlobal = novo;
  await contextoGlobal.workspaceState.update(CHAVE_ESTILO, novo);
  if ((antes === 'guias') === (novo === 'guias')) return;
  // A lista leva so os canteiros com aba aberta agora; a volta reabre so eles.
  if (novo !== 'guias') {
    canteiros.forEach(c => { c.naLista = abas.has(c.id); });
    if (!naLista().length && canteiros[0]) canteiros[0].naLista = true;
  }
  const voltar = naLista().length ? naLista() : canteiros.slice(0, 1);
  await salvar();
  for (const aba of [...abas.values()]) aba.painel.dispose();
  if (novo === 'guias') voltar.forEach(c => abrirCanteiro(contexto, c));
  else abrirTodos(contexto);
  subirFixadas();
}

// Sessao fixada (alfinete na barra) fica viva mesmo sem aba que a mostre: a
// Nina precisa dela. O tamanho e provisorio; o terminal ajusta ao aparecer.
function subirFixadas() {
  for (const c of canteiros) {
    for (const g of c.guias || []) {
      if (!g.raiz) continue;
      for (const no of Arvore.sessoes(g.raiz)) {
        if (!no.sempre || sessoes.has(no.id)) continue;
        void abrirSessao(c.id, no.id, no.pasta, 120, 30, no.modelo, no.esforco,
          no.conversa || '', !!no.conversa, no.transcrito || '');
      }
    }
  }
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
  const c = { id: novoId(), nome: nome || nomeLivre(canteiros.map(x => x.nome)), guias: [], guiaAtiva: null, naLista: true };
  canteiros.push(c);
  await salvar();
  atualizarTodos();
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
  atualizarTodos();
}

// O canteiro da aba que esta na frente; com uma so aberta, ela mesma.
function canteiroAtivo() {
  for (const [id, aba] of abas) {
    if (!aba.painel.active) continue;
    if (id === TODOS) return canteiroDe(donoDaGuia(ativaTodos)) || naLista()[0] || null;
    return canteiroDe(id);
  }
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
  if (process.platform !== 'win32') return;   // a gaveta usa a API de janelas do Windows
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

  // Antes da primeira sessao: a porta vai no ambiente dela. A mesma de antes
  // do reload, porque a sessao viva so conhece aquela.
  try {
    ponte = Editor.iniciar(contexto, dirConfigClaude());
    const porta = await ponte.ligar(contexto.workspaceState.get(CHAVE_PORTA, 0));
    void contexto.workspaceState.update(CHAVE_PORTA, porta);
  } catch (erro) {
    ponte = null;
    console.error('Canteiro: sem ponte com o editor: ' + erro.message);
  }
  contexto.subscriptions.push(vscode.commands.registerCommand('canteiro.citar', citarNoPrompt));

  const salvo = salvoMaisNovo(contexto.workspaceState.get(CHAVE_ESTADO, null), arquivoBackup && lerBackup());
  canteiros = migrarEstado(salvo, novoId);
  proximoNumero = numerar(canteiros, numeros, (salvo && salvo.proximoNumero) || 1).proximo;
  estiloGlobal = contexto.workspaceState.get(CHAVE_ESTILO, 'guias');
  // Lista sem canteiro nenhum (estado de antes do naLista, ou o do incidente
  // de 30/10): volta para guias em vez de abrir uma aba vazia.
  if (estiloGlobal !== 'guias' && !naLista().length) estiloGlobal = 'guias';
  ativaTodos = contexto.workspaceState.get(CHAVE_ATIVA_TODOS, null);

  // O relator entra em cada claude por um arquivo de settings extras: a status
  // line dele le o modelo real, os hooks avisam quando a sessao responde.
  try {
    fs.mkdirSync(dirEstado, { recursive: true });
    // Copia num caminho fixo: a sessao vive mais que a versao da extensao
    // (o servidor segura o processo) e o gancho dela guarda o caminho de
    // quando subiu. Fixo, toda versao nova vale ja nas sessoes abertas.
    const relator = path.join(guarda, 'relator.js');
    fs.copyFileSync(path.join(contexto.extensionPath, 'relator.js'), relator);
    fs.writeFileSync(arquivoSettings, JSON.stringify(settingsDoRelator(relator), null, 2));
    ligarMudanca();
    vigiarEstado(contexto);
    publicarVivas();
    const relogio = setInterval(() => { publicarVivas(); mudanca.varrer(); }, 5000);
    contexto.subscriptions.push({ dispose: () => { clearInterval(relogio); apagarVivas(); } });
  } catch (erro) {
    // Sem isso as sessoes rodam igual, so sem modelo real e sem avisos.
    arquivoSettings = null;
    vscode.window.showWarningMessage('Canteiro: avisos e modelo real desligados: ' + erro.message);
  }

  // Sobe ja, sem esperar a aba montar (aba adormecida ou guia escondida).
  subirFixadas();
  void lerTodosOsResumos();

  // Faxina de sexta: confere ao voltar para a janela e de meia em meia hora.
  const relogio = setInterval(talvezFaxina, 30 * 60000);
  const primeira = setTimeout(talvezFaxina, 60000);
  contexto.subscriptions.push(
    { dispose: () => { clearInterval(relogio); clearTimeout(primeira); } },
    vscode.window.onDidChangeWindowState(e => { if (e.focused) talvezFaxina(); }),
    vscode.commands.registerCommand('canteiro.faxina', () => faxina(false)),
  );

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
      atualizarTodos();
    }),
    // Sem argumento vem do botao; com uri, do clique direito numa pasta.
    vscode.commands.registerCommand('canteiro.novaGuia', async uri => {
      const c = canteiroAtivo() || (canteiros.length ? await escolherCanteiro(contexto) : await novoCanteiro(contexto));
      if (!c) return;
      const pasta = uri && uri.fsPath ? uri.fsPath : await escolherPasta();
      if (!pasta) return;
      abrirCanteiro(contexto, c);
      enviar(c.id, { t: 'novaGuia', pasta, canteiro: c.id });
    }),
    // Depois de recarregar a janela o VS Code reabre as abas; os processos
    // morreram com o host antigo, entao as sessoes sobem de novo do zero.
    vscode.window.registerWebviewPanelSerializer(TIPO_PAINEL, {
      async deserializeWebviewPanel(painel, estado) {
        // A aba unica so vale nos estilos de lista; nos outros, sai.
        if (estado && estado.canteiroId === TODOS) {
          if (estiloGlobal === 'guias' || abas.has(TODOS)) painel.dispose();
          else montar(contexto, { id: TODOS, nome: TITULO_TODOS }, painel);
          return;
        }
        if (estiloGlobal !== 'guias') {
          painel.dispose();   // aba de canteiro sobrando do estilo guias
          return;
        }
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
    if (estiloGlobal !== 'guias') {
      if (!abas.has(TODOS) && !rotulosDeAbas().includes(TITULO_TODOS)) abrirTodos(contexto);
      return;
    }
    canteirosParaReabrir(canteiros, [...abas.keys()], rotulosDeAbas())
      .forEach(c => abrirCanteiro(contexto, c));
  }, 1500);
  contexto.subscriptions.push({ dispose: () => clearTimeout(reabrir) });
}

// Sair do VS Code deixa as sessoes rodando no servidor; elas voltam na
// proxima abertura. O servidor se encerra sozinho depois de meia hora vazio.
function deactivate() {
  apagarVivas();
  if (ditado) ditado.proc.kill();
  Pip.fecharTudo();
  if (contexto_) contexto_.parar();
  for (const s of sessoes.values()) if (s.pty.desligar) s.pty.desligar();
  sessoes.clear();
}

module.exports = { activate, deactivate };
