// Servidor de sessoes: quem de fato segura os processos do Canteiro.
//
// Roda fora da extensao, como processo solto. Recarregar a janela do VS Code
// derruba a extensao, nunca este servidor: as sessoes continuam vivas e a
// extensao se reconecta nelas, com a tela de volta de onde parou.
//
// Sobe pelo Code.exe em modo node (ELECTRON_RUN_AS_NODE=1), que e o unico
// jeito de carregar o node-pty que ja vem compilado dentro do VS Code.
//
// Quem fala com ele: cliente.js (extensao) e pip.js (janela flutuante).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_BUFFER = 400_000;
const OCIOSO = 30 * 60 * 1000;   // sem nenhuma sessao por tanto tempo: sai

const sessoes = new Map();   // id -> { processo, buffer, ouvintes:Set, morta }
let ocioso = null;

function agora() {
  return new Date().toISOString().slice(11, 19);
}

function diga(...partes) {
  console.log(agora(), ...partes);
}

function carregarPty(raizDoVsCode) {
  const tentativas = ['node_modules.asar', 'node_modules']
    .map(sub => path.join(raizDoVsCode, sub, 'node-pty'));
  for (const alvo of tentativas) {
    try { return require(alvo); } catch (_) { /* tenta o proximo */ }
  }
  throw new Error('node-pty nao encontrado em ' + tentativas.join(' ou '));
}

// ---------- sessoes ----------

function emitir(reg, evento, dados) {
  for (const res of reg.ouvintes) {
    try {
      res.write('event: ' + evento + '\ndata: ' + JSON.stringify(dados) + '\n\n');
    } catch (_) {
      reg.ouvintes.delete(res);
    }
  }
}

function abrir(pty, id, o) {
  const existente = sessoes.get(id);
  if (existente && !existente.morta) {
    existente.processo.resize(Math.max(o.cols, 2), Math.max(o.rows, 2));
    return { anexou: true };
  }
  // Teto do servidor inteiro: vale para toda janela e todo caminho (tela,
  // Nina, janela flutuante). Em 30/10 eram 21 claude vivos e a maquina travou.
  if (o.teto > 0 && sessoes.size >= o.teto) {
    diga('sessao', id, 'recusada: teto de', o.teto);
    return { erro: sessoes.size + ' sessões vivas (limite canteiro.maxSessoes = ' + o.teto + ')', segurada: true };
  }
  const processo = pty.spawn(o.shell, o.args, {
    name: 'xterm-256color',
    cols: Math.max(o.cols, 2),
    rows: Math.max(o.rows, 2),
    cwd: o.cwd,
    env: o.env,
    useConpty: true,
  });
  const reg = {
    processo, buffer: '', ouvintes: new Set(), morta: false,
    ultimo: Date.now(), dormir: o.dormir || 0, rotulo: o.rotulo || '',
  };
  sessoes.set(id, reg);
  clearTimeout(ocioso);

  processo.onData(dados => {
    reg.ultimo = Date.now();
    reg.buffer += dados;
    if (reg.buffer.length > MAX_BUFFER) reg.buffer = reg.buffer.slice(-MAX_BUFFER);
    emitir(reg, 'dados', dados);
  });
  processo.onExit(({ exitCode }) => {
    reg.morta = true;
    emitir(reg, 'saiu', exitCode);
    sessoes.delete(id);
    diga('sessao', id, 'saiu com', exitCode);
    agendarSaida();
  });
  diga('sessao', id, 'aberta em', o.cwd);
  return { anexou: false };
}

function matar(id) {
  const reg = sessoes.get(id);
  if (!reg) return false;
  sessoes.delete(id);
  try { reg.processo.kill(); } catch (_) { /* ja morreu */ }
  diga('sessao', id, 'encerrada a pedido');
  agendarSaida();
  return true;
}

// Sessao sem entrada nem saida ha `dormir` ms fecha o claude. A aba fica e
// retoma a conversa no clique. Claude parado nao escreve nada (medido em
// 30/10); trabalhando, escreve o tempo todo. Sem isto todas ficavam vivas
// e, na volta da suspensao, reconectavam juntas e travavam a maquina.
// Fecha o claude avisando a tela que ele dormiu (a aba retoma no clique), em
// vez de "caiu", que a faria subir de novo sozinha.
function adormecer(id, agoraMs = Date.now()) {
  const reg = sessoes.get(id);
  if (!reg) return false;
  const min = Math.round((agoraMs - reg.ultimo) / 60000);
  emitir(reg, 'dormiu', min);
  diga('sessao', id, 'dormiu: parada ha', min, 'min');
  return matar(id);
}

function adormecerParadas(agoraMs = Date.now()) {
  for (const [id, reg] of sessoes) {
    if (reg.dormir && agoraMs - reg.ultimo >= reg.dormir) adormecer(id, agoraMs);
  }
}

// Sem sessao nenhuma por meia hora o servidor sai sozinho, para nao ficar
// um processo solto para sempre depois que voce fecha tudo.
function agendarSaida() {
  clearTimeout(ocioso);
  if (sessoes.size) return;
  ocioso = setTimeout(() => {
    if (sessoes.size) return;
    diga('sem sessoes ha muito tempo; saindo');
    process.exit(0);
  }, OCIOSO);
  // quem segura o servidor de pe e a porta aberta, nunca este relogio
  if (ocioso.unref) ocioso.unref();
}

// ---------- http ----------

function corpo(req) {
  return new Promise(resolve => {
    let texto = '';
    req.on('data', p => { texto += p; if (texto.length > 4e6) req.destroy(); });
    req.on('end', () => resolve(texto));
  });
}

function criarServidor(pty, chave) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.searchParams.get('k') !== chave) {
      res.writeHead(403).end('nao');
      return;
    }
    const [, rota, bruto] = url.pathname.split('/');
    const id = decodeURIComponent(bruto || '');
    const reg = sessoes.get(id);

    if (rota === 'saude') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        ok: true, pid: process.pid, sessoes: [...sessoes.keys()],
        lista: [...sessoes].map(([i, r]) => ({ id: i, ultimo: r.ultimo, rotulo: r.rotulo })),
      }));
      return;
    }

    if (rota === 'abrir' && req.method === 'POST') {
      try {
        const o = JSON.parse(await corpo(req));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(abrir(pty, id, o)));
      } catch (erro) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ erro: erro.message }));
      }
      return;
    }

    if (rota === 'fluxo') {
      if (!reg) { res.writeHead(404).end('nao'); return; }
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive',
      });
      reg.ouvintes.add(res);
      // o que ja estava na tela antes de voce chegar
      res.write('event: inicio\ndata: ' + JSON.stringify(reg.buffer) + '\n\n');
      const batida = setInterval(() => { try { res.write(': .\n\n'); } catch (_) { /* fechou */ } }, 20000);
      req.on('close', () => { clearInterval(batida); reg.ouvintes.delete(res); });
      return;
    }

    if (rota === 'entrada' && req.method === 'POST') {
      const texto = await corpo(req);
      if (reg) { reg.ultimo = Date.now(); try { reg.processo.write(texto); } catch (_) { /* saindo */ } }
      res.writeHead(204).end();
      return;
    }

    if (rota === 'tamanho' && req.method === 'POST') {
      const c = Number(url.searchParams.get('c'));
      const r = Number(url.searchParams.get('r'));
      if (reg && c > 1 && r > 1) { try { reg.processo.resize(c, r); } catch (_) { /* saindo */ } }
      res.writeHead(204).end();
      return;
    }

    if (rota === 'adormecer' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ dormiu: adormecer(id) }));
      return;
    }

    if (rota === 'matar' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ matou: matar(id) }));
      return;
    }

    res.writeHead(404).end('nao');
  });
}

// ---------- inicio ----------

function main() {
  const raizDoVsCode = process.argv[2];
  const trava = process.argv[3];
  if (!raizDoVsCode || !trava) throw new Error('uso: servidor.js <appRoot> <arquivo de trava>');

  const pty = carregarPty(raizDoVsCode);
  const chave = crypto.randomBytes(18).toString('hex');
  const servidor = criarServidor(pty, chave);

  servidor.listen(0, '127.0.0.1', () => {
    const porta = servidor.address().port;
    fs.mkdirSync(path.dirname(trava), { recursive: true });
    fs.writeFileSync(trava, JSON.stringify({ porta, chave, pid: process.pid }), { mode: 0o600 });
    diga('servidor de sessoes no ar na porta', porta, 'pid', process.pid);
    agendarSaida();
  });
  setInterval(() => adormecerParadas(), 60000);

  const sair = () => {
    try { fs.unlinkSync(trava); } catch (_) { /* ja sumiu */ }
    process.exit(0);
  };
  process.on('SIGINT', sair);
  process.on('SIGTERM', sair);
  process.on('uncaughtException', erro => diga('erro solto:', erro.stack || erro.message));
}

if (require.main === module) main();
module.exports = { criarServidor, abrir, matar, sessoes, carregarPty, adormecerParadas, adormecer };
