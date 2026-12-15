// A ponte entre o claude de cada sessao e o editor. O claude procura um
// arquivo ~/.claude/ide/<porta>.lock, liga em ws://127.0.0.1:<porta> com a
// senha que esta nele e passa a chamar ferramentas do editor (MCP: JSON-RPC
// em quadros de texto). A extensao oficial aceita uma sessao por vez e derruba
// a anterior; aqui cada sessao tem a sua ligacao e todas ficam de pe.
// Sem vscode aqui dentro: as ferramentas chegam prontas (ver editor.js).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAXIMO = 64 * 1024 * 1024;

function quadro(tipo, dados) {
  const n = dados.length;
  const cab = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  cab[0] = 0x80 | tipo;
  if (n < 126) cab[1] = n;
  else if (n < 65536) { cab[1] = 126; cab.writeUInt16BE(n, 2); }
  else { cab[1] = 127; cab.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([cab, dados]);
}

// Le os quadros que chegam picados no socket. aoTexto recebe a mensagem inteira.
function leitor(aoTexto, aoControle, aoErro) {
  let resto = Buffer.alloc(0);
  let partes = [];
  let soma = 0;
  return pedaco => {
    resto = resto.length ? Buffer.concat([resto, pedaco]) : pedaco;
    for (;;) {
      if (resto.length < 2) return;
      const fim = !!(resto[0] & 0x80), tipo = resto[0] & 0x0f;
      let n = resto[1] & 0x7f, p = 2;
      if (!(resto[1] & 0x80)) return aoErro();   // cliente sempre mascara
      if (n === 126) { if (resto.length < 4) return; n = resto.readUInt16BE(2); p = 4; }
      else if (n === 127) { if (resto.length < 10) return; n = Number(resto.readBigUInt64BE(2)); p = 10; }
      if (n + soma > MAXIMO) return aoErro();
      if (resto.length < p + 4 + n) return;
      const mascara = resto.subarray(p, p + 4);
      const dados = Buffer.from(resto.subarray(p + 4, p + 4 + n));
      for (let i = 0; i < n; i++) dados[i] ^= mascara[i & 3];
      resto = resto.subarray(p + 4 + n);
      if (tipo >= 8) { aoControle(tipo, dados); continue; }
      partes.push(dados);
      soma += n;
      if (!fim) continue;
      const texto = Buffer.concat(partes).toString('utf8');
      partes = [];
      soma = 0;
      aoTexto(texto);
    }
  };
}

function iguais(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ferramentas: { nome: { descricao, campos: {nome: obrigatorio}, rodar(args, { ligacao, sinal }) -> [textos] } }
function criar({ dirClaude, pastas, ferramentas, aoLigar = () => {}, aoCair = () => {}, versao = '0' }) {
  const ligacoes = new Set();
  const senha = crypto.randomUUID();
  let porta = null;
  const dirLock = path.join(dirClaude, 'ide');
  const lock = () => path.join(dirLock, porta + '.lock');

  async function responder(ligacao, msg) {
    const { id, method, params = {} } = msg;
    if (method === 'notifications/cancelled') {
      const c = ligacao.rodando.get(params.requestId);
      if (c) c.abort();
      return;
    }
    if (method === 'notifications/initialized') return aoLigar(ligacao);
    if (id === undefined || !method) return;   // resposta ou aviso que nao interessa
    const ok = result => ligacao.enviar({ jsonrpc: '2.0', id, result });
    const erro = (code, message) => ligacao.enviar({ jsonrpc: '2.0', id, error: { code, message } });
    if (method === 'ping') return ok({});
    if (method === 'initialize') {
      return ok({
        protocolVersion: params.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'canteiro', version: versao },
      });
    }
    if (method === 'tools/list') {
      return ok({ tools: Object.entries(ferramentas).map(([name, f]) => ({
        name, description: f.descricao,
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(Object.keys(f.campos).map(c => [c, { type: 'string' }])),
          required: Object.keys(f.campos).filter(c => f.campos[c]),
        },
      })) });
    }
    if (method !== 'tools/call') return erro(-32601, 'Method not found');
    const f = Object.hasOwn(ferramentas, params.name) && ferramentas[params.name];
    if (!f) return erro(-32602, 'Unknown tool: ' + params.name);
    const corte = new AbortController();
    ligacao.rodando.set(id, corte);
    try {
      const textos = await f.rodar(params.arguments || {}, { ligacao, sinal: corte.signal });
      if (!corte.signal.aborted) ok({ content: textos.map(text => ({ type: 'text', text })) });
    } catch (e) {
      if (!corte.signal.aborted) ok({ content: [{ type: 'text', text: String(e && e.message || e) }], isError: true });
    } finally {
      ligacao.rodando.delete(id);
    }
  }

  const servidor = http.createServer((_req, res) => { res.statusCode = 404; res.end(); });
  servidor.on('upgrade', (req, socket, sobra) => {
    socket.on('error', () => {});
    const chave = req.headers['sec-websocket-key'];
    // Pagina da internet tambem alcanca o 127.0.0.1, mas o navegador manda Origin.
    if (!chave || req.headers.origin || !iguais(req.headers['x-claude-code-ide-authorization'], senha)) {
      return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n', () => socket.destroy());
    }
    const aceite = crypto.createHash('sha1').update(chave + GUID).digest('base64');
    const mcp = String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim()).includes('mcp');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '
      + aceite + (mcp ? '\r\nSec-WebSocket-Protocol: mcp' : '') + '\r\n\r\n');
    socket.setNoDelay(true);
    const ligacao = {
      rodando: new Map(),
      enviar(obj) { if (socket.writable) socket.write(quadro(1, Buffer.from(JSON.stringify(obj)))); },
      fechar() { if (socket.writable) socket.end(quadro(8, Buffer.from([0x03, 0xe9])), () => socket.destroy()); },
    };
    ligacoes.add(ligacao);
    const cair = () => {
      if (!ligacoes.delete(ligacao)) return;
      for (const c of ligacao.rodando.values()) c.abort();
      aoCair(ligacao);
    };
    socket.on('data', leitor(
      texto => {
        let msg;
        try { msg = JSON.parse(texto); } catch (_) { return; }
        for (const m of Array.isArray(msg) ? msg : [msg]) void responder(ligacao, m || {});
      },
      (tipo, dados) => {
        if (tipo === 9) socket.write(quadro(10, dados));
        if (tipo === 8) { ligacao.fechar(); cair(); }
      },
      () => socket.destroy(),
    ));
    socket.on('close', cair);
    socket.on('end', () => socket.destroy());   // o http deixa o socket meio aberto
    if (sobra && sobra.length) socket.unshift(sobra);
  });

  function escutar(p) {
    return new Promise((ok, falhou) => {
      servidor.once('error', falhou);
      servidor.listen(p, '127.0.0.1', () => { servidor.off('error', falhou); ok(servidor.address().port); });
    });
  }

  function anotar() {
    if (!porta) return;
    fs.mkdirSync(dirLock, { recursive: true, mode: 0o700 });
    fs.writeFileSync(lock(), JSON.stringify({
      pid: process.pid, workspaceFolders: pastas(), ideName: 'Canteiro', transport: 'ws',
      runningInWindows: process.platform === 'win32', authToken: senha,
    }), { mode: 0o600 });
  }

  return {
    // A mesma porta de antes do reload: a sessao viva guarda o numero dela.
    async ligar(preferida) {
      porta = await escutar(preferida || 0).catch(() => escutar(0));
      anotar();
      return porta;
    },
    anotar,
    porta: () => porta,
    quantas: () => ligacoes.size,
    avisar(method, params, uma) {
      for (const l of uma ? [uma] : ligacoes) l.enviar({ jsonrpc: '2.0', method, params });
    },
    desligar() {
      if (porta) try { fs.unlinkSync(lock()); } catch (_) { /* ja saiu */ }
      for (const l of ligacoes) l.fechar();
      servidor.close();
    },
  };
}

module.exports = { criar, quadro, leitor };
