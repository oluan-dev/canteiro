// Ponta da extensao para o servidor de sessoes.
//
// Entrega um objeto com a mesma cara de um processo do node-pty
// (onData, onExit, write, resize, kill), para o resto da extensao continuar
// escrevendo igual. A diferenca e que o processo nao mora aqui: recarregar a
// janela do VS Code nao encosta nele.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let trava = null;      // caminho do arquivo com porta e chave
let servidor = null;   // { porta, chave, pid }

function lerTrava() {
  try {
    const d = JSON.parse(fs.readFileSync(trava, 'utf8'));
    if (d && d.porta && d.chave) return d;
  } catch (_) { /* sem trava: servidor novo */ }
  return null;
}

function pedir(caminho, opcoes = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: servidor.porta, method: opcoes.metodo || 'GET',
      path: caminho + (caminho.includes('?') ? '&' : '?') + 'k=' + servidor.chave,
      timeout: opcoes.espera || 4000,
    }, res => {
      let texto = '';
      res.on('data', p => { texto += p; });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error('servidor devolveu ' + res.statusCode));
        try { resolve(texto ? JSON.parse(texto) : {}); } catch (_) { resolve({}); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('servidor nao respondeu')));
    req.on('error', reject);
    if (opcoes.corpo !== undefined) req.write(opcoes.corpo);
    req.end();
  });
}

async function vivo() {
  if (!servidor) return false;
  try {
    const r = await pedir('/saude', { espera: 1500 });
    return !!r.ok;
  } catch (_) {
    return false;
  }
}

function subir(execPath, appRoot, raizExtensao, registro) {
  const proc = spawn(execPath, [path.join(raizExtensao, 'servidor.js'), appRoot, trava], {
    detached: true, windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', registro, registro],
  });
  proc.unref();
}

function esperar(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// Garante um servidor no ar e devolve onde ele esta. Ja rodando de uma janela
// anterior: reusa, que e o que faz as sessoes sobreviverem ao reload.
async function garantir({ execPath, appRoot, raizExtensao, pastaEstado }) {
  trava = path.join(pastaEstado, 'servidor.json');
  servidor = lerTrava();
  if (await vivo()) return servidor;

  fs.mkdirSync(pastaEstado, { recursive: true });
  const registro = fs.openSync(path.join(pastaEstado, 'servidor.log'), 'a');
  subir(execPath, appRoot, raizExtensao, registro);

  for (let tentativa = 0; tentativa < 50; tentativa += 1) {
    await esperar(100);
    servidor = lerTrava();
    if (servidor && await vivo()) return servidor;
  }
  throw new Error('o servidor de sessoes nao subiu; veja ' + path.join(pastaEstado, 'servidor.log'));
}

async function vivas() {
  try {
    const r = await pedir('/saude', { espera: 1500 });
    return r.sessoes || [];
  } catch (_) {
    return [];
  }
}

// Liga o fluxo de saida de uma sessao e devolve como desligar.
function ouvir(id, aoInicio, aoDado, aoSair) {
  const req = http.request({
    host: '127.0.0.1', port: servidor.porta, method: 'GET',
    path: '/fluxo/' + encodeURIComponent(id) + '?k=' + servidor.chave,
  }, res => {
    res.setEncoding('utf8');
    let sobra = '';
    res.on('data', pedaco => {
      sobra += pedaco;
      const blocos = sobra.split('\n\n');
      sobra = blocos.pop();
      for (const bloco of blocos) {
        const evento = (bloco.match(/^event: (.+)$/m) || [])[1];
        const cru = (bloco.match(/^data: ([\s\S]*)$/m) || [])[1];
        if (!evento || cru === undefined) continue;
        let valor;
        try { valor = JSON.parse(cru); } catch (_) { continue; }
        if (evento === 'inicio') aoInicio(valor);
        else if (evento === 'dados') aoDado(valor);
        else if (evento === 'saiu') aoSair(valor);
      }
    });
  });
  req.on('error', () => { /* servidor caiu: a sessao aparece encerrada */ });
  req.end();
  return () => req.destroy();
}

// O objeto com cara de processo. `anexou` diz se a sessao ja existia, para
// quem chama saber que a tela veio de volta em vez de comecar do zero.
async function abrir(id, opcoes) {
  const r = await pedir('/abrir/' + encodeURIComponent(id), {
    metodo: 'POST', corpo: JSON.stringify(opcoes), espera: 15000,
  });
  if (r.erro) throw new Error(r.erro);

  const ganchos = { dados: null, saiu: null, inicio: null };
  const desligar = ouvir(id,
    buffer => ganchos.inicio && ganchos.inicio(buffer),
    dados => ganchos.dados && ganchos.dados(dados),
    codigo => ganchos.saiu && ganchos.saiu({ exitCode: codigo }));

  return {
    anexou: !!r.anexou,
    onInicio: cb => { ganchos.inicio = cb; },
    onData: cb => { ganchos.dados = cb; },
    onExit: cb => { ganchos.saiu = cb; },
    write: dados => pedir('/entrada/' + encodeURIComponent(id), { metodo: 'POST', corpo: dados })
      .catch(() => { /* sessao saindo */ }),
    resize: (c, r2) => pedir(`/tamanho/${encodeURIComponent(id)}?c=${c}&r=${r2}`, { metodo: 'POST' })
      .catch(() => { /* sessao saindo */ }),
    kill: () => {
      desligar();
      return pedir('/matar/' + encodeURIComponent(id), { metodo: 'POST' })
        .catch(() => { /* ja morreu */ });
    },
    desligar,
  };
}

module.exports = { garantir, abrir, vivas };
