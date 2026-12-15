const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { criar, leitor } = require('../ponte');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ponte-'));
const lerLock = (d, porta) => JSON.parse(fs.readFileSync(path.join(d, 'ide', porta + '.lock'), 'utf8'));
const esperar = async f => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail('nao chegou'); };

// Quadro de cliente: mascarado.
function quadro(texto, tipo = 1, fim = true) {
  const d = Buffer.from(texto), m = Buffer.from([1, 2, 3, 4]);
  const cab = d.length < 126 ? Buffer.from([0, 0x80 | d.length]) : Buffer.from([0, 0x80 | 127, 0, 0, 0, 0, 0, 0, 0, 0]);
  if (d.length >= 126) cab.writeBigUInt64BE(BigInt(d.length), 2);
  cab[0] = (fim ? 0x80 : 0) | tipo;
  return Buffer.concat([cab, m, Buffer.from(d.map((b, i) => b ^ m[i & 3]))]);
}

function ligar(porta, senha, extra = {}) {
  return new Promise((ok, nao) => {
    const r = http.request({ host: '127.0.0.1', port: porta, headers: { Connection: 'Upgrade', Upgrade: 'websocket',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Protocol': 'mcp',
      'X-Claude-Code-Ide-Authorization': senha, ...extra } });
    r.on('response', x => { x.resume(); r.destroy(); nao(new Error('http ' + x.statusCode)); });
    r.on('error', nao);
    r.on('upgrade', (res, socket) => {
      const chegou = [];
      let buf = Buffer.alloc(0);
      socket.on('data', d => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (buf.length < 2) return;
          let n = buf[1], p = 2;
          if (n === 126) { n = buf.readUInt16BE(2); p = 4; } else if (n === 127) { n = Number(buf.readBigUInt64BE(2)); p = 10; }
          if (buf.length < p + n) return;
          if ((buf[0] & 15) === 1) chegou.push(JSON.parse(buf.subarray(p, p + n)));
          buf = buf.subarray(p + n);
        }
      });
      ok({ res, socket, chegou, manda: o => socket.write(quadro(JSON.stringify(o))) });
    });
    r.end();
  });
}

test('quadro picado, partido em dois e grande', () => {
  const lidos = [];
  const l = leitor(t => lidos.push(t), () => {}, () => assert.fail());
  const tudo = Buffer.concat([quadro('olá ', 1, false), quadro('mundo', 0), quadro('x'.repeat(70000))]);
  for (let i = 0; i < tudo.length; i += 777) l(tudo.subarray(i, i + 777));
  assert.deepStrictEqual(lidos, ['olá mundo', 'x'.repeat(70000)]);
});

test('varias sessoes ligadas ao mesmo tempo, cada uma com a resposta dela', async () => {
  const d = dir();
  const p = criar({ dirClaude: d, pastas: () => ['/p'], ferramentas: {
    eco: { descricao: 'e', campos: { a: true }, rodar: async ({ a }) => ['1' + a, 'b'] },
    trava: { descricao: 't', campos: {}, rodar: (_a, { sinal }) => new Promise(ok => sinal.addEventListener('abort', () => { cortou = true; ok([]); })) },
  } });
  let cortou = false;
  const porta = await p.ligar();
  const l = lerLock(d, porta);
  assert.deepStrictEqual(l.workspaceFolders, ['/p']);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(d, 'ide', porta + '.lock')).mode & 0o777, 0o600);
  const a = await ligar(porta, l.authToken), b = await ligar(porta, l.authToken);
  assert.strictEqual(a.res.headers['sec-websocket-accept'], 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  a.manda({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 'x' } });
  a.manda({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  b.manda({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'eco', arguments: { a: 'é' } } });
  await esperar(() => a.chegou.length === 2 && b.chegou.length === 1);
  assert.strictEqual(a.chegou[0].result.protocolVersion, 'x');
  assert.deepStrictEqual(a.chegou[1].result.tools.map(t => t.name), ['eco', 'trava']);
  assert.deepStrictEqual(b.chegou[0].result.content.map(c => c.text), ['1é', 'b']);
  assert.strictEqual(p.quantas(), 2);
  p.avisar('oi', { n: 1 });
  await esperar(() => a.chegou.length === 3 && b.chegou.length === 2);
  // Sessao que morre solta o que estava esperando.
  a.manda({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'trava' } });
  await new Promise(r => setTimeout(r, 50));
  a.socket.destroy();
  await esperar(() => cortou && p.quantas() === 1);
  p.desligar();
  b.socket.destroy();
  assert.deepStrictEqual(fs.readdirSync(path.join(d, 'ide')), []);
});

test('sem a senha ou vindo de pagina da internet nao entra', async () => {
  const d = dir();
  const p = criar({ dirClaude: d, pastas: () => [], ferramentas: {} });
  const porta = await p.ligar();
  await assert.rejects(ligar(porta, 'errada'), /401/);
  await assert.rejects(ligar(porta, lerLock(d, porta).authToken, { Origin: 'https://x.com' }), /401/);
  p.desligar();
  const q = criar({ dirClaude: d, pastas: () => [], ferramentas: {} });
  assert.strictEqual(await q.ligar(porta), porta);   // volta na mesma porta
  q.desligar();
});
