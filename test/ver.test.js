// Guarda o ver.js: o claude roda ele para pôr imagem na janelinha do Canteiro.
const test = require('node:test');
const assert = require('node:assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VER = path.join(__dirname, '..', 'ver.js');
const rodar = (args, env) => cp.spawnSync(process.execPath, [VER, ...args],
  { env: { ...process.env, ...env }, encoding: 'utf8' });

test('grava o pedido com caminho absoluto, aceitando /c/ do Git Bash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ver-'));
  const img = path.join(dir, 'a.png');
  fs.writeFileSync(img, 'x');
  const bash = img.replace(/^([a-zA-Z]):\\/, (_, l) => '/' + l.toLowerCase() + '/').replace(/\\/g, '/');
  const r = rodar([process.platform === 'win32' ? bash : img], { CANTEIRO_ESTADO: dir, CANTEIRO_SESSAO: 's1' });
  assert.strictEqual(r.status, 0, r.stderr);
  const pedido = JSON.parse(fs.readFileSync(path.join(dir, 's1.imagem.json'), 'utf8'));
  assert.deepStrictEqual(pedido.caminhos.map(c => path.normalize(c).toLowerCase()), [img.toLowerCase()]);
});

test('arquivo que nao existe nao grava nada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ver-'));
  const r = rodar([path.join(dir, 'nao.png')], { CANTEIRO_ESTADO: dir, CANTEIRO_SESSAO: 's1' });
  assert.notStrictEqual(r.status, 0);
  assert.ok(!fs.existsSync(path.join(dir, 's1.imagem.json')));
});

test('fora do Canteiro avisa e sai', () => {
  const r = rodar(['a.png'], { CANTEIRO_ESTADO: '', CANTEIRO_SESSAO: '' });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /fora do Canteiro/);
});
