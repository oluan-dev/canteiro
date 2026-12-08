// O servidor de sessoes morrer nao pode deixar o painel parecendo vivo: a
// sessao tem que avisar que caiu, para o webview pedir ela de novo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Servidor = require('../servidor.js');
const Cliente = require('../cliente.js');

const ptyFalso = {
  spawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }),
};

test('servidor morrendo avisa a sessao que ela caiu', async () => {
  const chave = 'k-teste';
  const http = Servidor.criarServidor(ptyFalso, chave);
  await new Promise(r => http.listen(0, '127.0.0.1', r));
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-cliente-'));
  fs.writeFileSync(path.join(pasta, 'servidor.json'),
    JSON.stringify({ porta: http.address().port, chave, pid: process.pid }));

  await Cliente.garantir({ pastaEstado: pasta });
  const proc = await Cliente.abrir('s1', { shell: 'x', args: [], cwd: pasta, cols: 80, rows: 24 });
  const caiu = new Promise(r => proc.onCaiu(r));
  await new Promise(r => setTimeout(r, 50));   // fluxo ligado

  http.closeAllConnections();
  http.close();
  await Promise.race([caiu, new Promise((_, n) => setTimeout(() => n(new Error('nao avisou')), 2000))]);
});

test('desligar de proposito nao conta como queda', async () => {
  const chave = 'k-teste2';
  const http = Servidor.criarServidor(ptyFalso, chave);
  await new Promise(r => http.listen(0, '127.0.0.1', r));
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-cliente-'));
  fs.writeFileSync(path.join(pasta, 'servidor.json'),
    JSON.stringify({ porta: http.address().port, chave, pid: process.pid }));

  await Cliente.garantir({ pastaEstado: pasta });
  const proc = await Cliente.abrir('s2', { shell: 'x', args: [], cwd: pasta, cols: 80, rows: 24 });
  let caiu = false;
  proc.onCaiu(() => { caiu = true; });
  await new Promise(r => setTimeout(r, 50));
  proc.desligar();
  http.closeAllConnections();
  http.close();
  await new Promise(r => setTimeout(r, 100));
  assert.strictEqual(caiu, false);
});
