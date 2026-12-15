// Ponte do PiP: uma janela de verdade, fora do VS Code, mostrando UMA sessao.
//
// O processo continua morando na extensao. Esta ponte e um servidor http so
// em 127.0.0.1, com chave sorteada, que entrega a pagina do terminal, derrama
// a saida por SSE e devolve o que voce digita. A janela em si e o pip.pyw:
// sem moldura, sempre no topo, arrastavel e redimensionavel.
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { pythonDoSistema } = require('./lib');

// A janela roda sem console: sem isto, erro de Python some sem deixar rastro.
const LOG = path.join(os.tmpdir(), 'canteiro-pip.log');

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

let servidor = null;
let porta = 0;
let chave = '';
const ouvintes = new Map();   // sessaoId -> Set de respostas SSE abertas
const janelas = new Map();    // sessaoId -> processo da janela

// Ganchos para o extension.js, preenchidos no primeiro uso.
let ganchos = null;

function sse(res, evento, dados) {
  res.write('event: ' + evento + '\ndata: ' + JSON.stringify(dados) + '\n\n');
}

// Chamado pelo extension.js em toda saida de sessao. Sem janela aberta nao faz nada.
function emitir(sessaoId, evento, dados) {
  const alvo = ouvintes.get(sessaoId);
  if (!alvo || !alvo.size) return;
  for (const res of alvo) {
    try { sse(res, evento, dados); } catch (_) { alvo.delete(res); }
  }
}

function corpo(req) {
  return new Promise(resolve => {
    let texto = '';
    req.setEncoding('utf8');   // acento partido entre dois pedacos
    req.on('data', p => { texto += p; if (texto.length > 1e6) req.destroy(); });
    req.on('end', () => resolve(texto));
  });
}

const LIMITE_ANEXO = 25 * 1024 * 1024;

// Bytes de um anexo; null se passou do limite (o resto e lido e jogado fora,
// para a resposta de recusa chegar inteira na janela).
function bytes(req) {
  return new Promise((resolve, reject) => {
    let pedacos = [];
    let total = 0;
    req.on('data', p => {
      total += p.length;
      if (total > LIMITE_ANEXO) pedacos = [];
      else pedacos.push(p);
    });
    req.on('end', () => resolve(total > LIMITE_ANEXO ? null : Buffer.concat(pedacos)));
    req.on('error', reject);
  });
}

function servir(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.searchParams.get('k') !== chave) {
    res.writeHead(403).end('nao');
    return;
  }
  const [, rota, resto] = url.pathname.split('/');
  const sid = decodeURIComponent(resto || '');

  if (rota === 'r') {  // xterm e companhia, direto da pasta media
    const nome = path.basename(sid);
    const arquivo = path.join(ganchos.media, nome);
    if (!TIPOS[path.extname(nome)] || !fs.existsSync(arquivo)) {
      res.writeHead(404).end('nao');
      return;
    }
    res.writeHead(200, { 'content-type': TIPOS[path.extname(nome)] });
    fs.createReadStream(arquivo).pipe(res);
    return;
  }

  if (rota === 'p') {  // a pagina, com a chave e o id ja dentro
    const pagina = fs.readFileSync(path.join(ganchos.media, 'pip.html'), 'utf8')
      .replace(/__CHAVE__/g, chave)
      .replace(/__SESSAO__/g, encodeURIComponent(sid))
      .replace(/__NOME__/g, (ganchos.nome(sid) || 'sessao').replace(/[<&]/g, ''));
    res.writeHead(200, { 'content-type': TIPOS['.html'] });
    res.end(pagina);
    return;
  }

  if (rota === 'f') {  // a saida: primeiro o que ja tinha, depois ao vivo
    res.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive',
    });
    if (!ouvintes.has(sid)) ouvintes.set(sid, new Set());
    ouvintes.get(sid).add(res);
    sse(res, 'dados', ganchos.buffer(sid) || '');
    sse(res, 'ditado', !!ganchos.ditando(sid));
    const batida = setInterval(() => { try { res.write(': .\n\n'); } catch (_) { /* fechou */ } }, 20000);
    req.on('close', () => {
      clearInterval(batida);
      const alvo = ouvintes.get(sid);
      if (alvo) alvo.delete(res);
    });
    return;
  }

  if (rota === 'e' && req.method === 'POST') {
    corpo(req).then(texto => {
      ganchos.entrada(sid, texto);
      res.writeHead(204).end();
    });
    return;
  }

  if (rota === 'm' && req.method === 'POST') {  // microfone liga e desliga
    ganchos.ditar(sid);
    res.writeHead(204).end();
    return;
  }

  if (rota === 'c' && req.method === 'POST') {  // caminhos escolhidos no Mac
    corpo(req).then(texto => {
      ganchos.caminhos(sid, JSON.parse(texto));
      res.writeHead(204).end();
    }).catch(() => res.writeHead(400).end());
    return;
  }

  if (rota === 'a' && req.method === 'POST') {  // foto colada ou arquivo, em bytes
    bytes(req).then(b => {
      if (!b) return res.writeHead(413).end();
      res.writeHead(ganchos.arquivo(sid, url.searchParams.get('n') || 'arquivo', b) ? 204 : 400).end();
    }).catch(() => res.writeHead(500).end());
    return;
  }

  if (rota === 't' && req.method === 'POST') {
    const c = Number(url.searchParams.get('c'));
    const r = Number(url.searchParams.get('r'));
    if (c > 1 && r > 1) ganchos.tamanho(sid, c, r);
    res.writeHead(204).end();
    return;
  }

  res.writeHead(404).end('nao');
}

function garantirServidor(novosGanchos) {
  ganchos = novosGanchos;
  if (servidor) return Promise.resolve();
  chave = crypto.randomBytes(18).toString('hex');
  servidor = http.createServer(servir);
  return new Promise((resolve, reject) => {
    servidor.once('error', reject);
    servidor.listen(0, '127.0.0.1', () => {
      porta = servidor.address().port;
      resolve();
    });
  });
}

// Abre a janela do PiP daquela sessao. Ja aberta: so traz para a frente.
async function abrir(sessaoId, novosGanchos) {
  await garantirServidor(novosGanchos);
  const aberta = janelas.get(sessaoId);
  if (aberta && !aberta.killed) return;
  const url = `http://127.0.0.1:${porta}/p/${encodeURIComponent(sessaoId)}?k=${chave}`;
  const saida = fs.openSync(LOG, 'a');
  const mac = process.platform === 'darwin';
  const linux = process.platform === 'linux';
  const script = path.join(ganchos.raiz, 'pip', ...(mac ? ['mac', 'canteiro-pip'] : linux ? ['linux', 'pip.py'] : ['pip.pyw']));
  // O .vsix pode perder a permissao de executar.
  if (mac) { try { fs.chmodSync(script, 0o755); } catch (_) { /* o spawn avisa */ } }
  const desloc = String(janelas.size * 28);
  const [programa, args] = mac ? [script, [url, desloc]]
    : linux ? [pythonDoSistema(), [script, url, desloc]] : ['pythonw', [script, url]];
  const proc = spawn(programa, args, {
    detached: true, windowsHide: true, stdio: ['ignore', saida, saida],
  });
  proc.on('error', erro => {
    janelas.delete(sessaoId);
    ganchos.falhou(erro);
    ganchos.fechou(sessaoId);   // devolve a sessao ao painel
  });
  proc.on('exit', codigo => {
    janelas.delete(sessaoId);
    try { fs.closeSync(saida); } catch (_) { /* ja fechado */ }
    if (codigo) ganchos.falhou(new Error('a janela saiu com erro; o motivo esta em ' + LOG));
    ganchos.fechou(sessaoId);
  });
  proc.unref();
  janelas.set(sessaoId, proc);
}

function fechar(sessaoId) {
  const proc = janelas.get(sessaoId);
  janelas.delete(sessaoId);
  if (proc && !proc.killed) { try { proc.kill(); } catch (_) { /* ja saiu */ } }
}

function fecharTudo() {
  for (const id of [...janelas.keys()]) fechar(id);
  if (servidor) { try { servidor.close(); } catch (_) { /* ja fechado */ } }
  servidor = null;
}

// garantirServidor e endereco ficam expostos para o teste levantar a ponte
// sem abrir janela nenhuma.
function endereco() {
  return { porta, chave };
}

const abertas = () => [...janelas.keys()];

module.exports = { abertas, abrir, fechar, fecharTudo, emitir, garantirServidor, endereco };
