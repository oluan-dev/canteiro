// A ponte do PiP e um servidor http na sua maquina. O que nao pode falhar
// calado: a chave, o que ela serve de disco, e a saida chegar na janela.
const { test, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Pip = require('../pip.js');

const escrito = [];
const ganchos = {
  raiz: path.join(__dirname, '..'),
  media: path.join(__dirname, '..', 'media'),
  nome: () => 'sessao de teste',
  buffer: () => 'ja estava na tela',
  entrada: (id, dados) => escrito.push([id, dados]),
  ditar: id => escrito.push([id, 'mic']),
  ditando: () => true,
  caminhos: (id, l) => escrito.push([id, l]),
  arquivo: (id, nome, b) => { escrito.push([id, nome, b.length]); return true; },
  tamanho: () => {},
  fechou: () => {},
  falhou: () => {},
};

let base = '';
let chave = '';

test('a ponte sobe so no 127.0.0.1', async () => {
  await Pip.garantirServidor(ganchos);
  const e = Pip.endereco();
  assert.ok(e.porta > 0);
  assert.strictEqual(e.chave.length, 36);
  base = 'http://127.0.0.1:' + e.porta;
  chave = e.chave;
});

test('sem a chave certa nao sai nada', async () => {
  assert.strictEqual((await fetch(base + '/r/xterm.css')).status, 403);
  assert.strictEqual((await fetch(base + '/r/xterm.css?k=chute')).status, 403);
});

test('so serve os arquivos da pasta media, e so os tipos certos', async () => {
  assert.strictEqual((await fetch(`${base}/r/xterm.css?k=${chave}`)).status, 200);
  // subir de pasta nao pode alcancar nada
  for (const alvo of ['..%2F..%2Fpackage.json', '..%5C..%5Clib.js', 'nao-existe.js']) {
    assert.strictEqual((await fetch(`${base}/r/${alvo}?k=${chave}`)).status, 404, alvo);
  }
});

test('a pagina sai com a chave e o id ja dentro', async () => {
  const texto = await (await fetch(`${base}/p/s1?k=${chave}`)).text();
  assert.ok(texto.includes(chave), 'a janela nao conseguiria falar com a ponte');
  assert.ok(!texto.includes('__CHAVE__') && !texto.includes('__SESSAO__'));
});

test('o que voce digita chega no processo', async () => {
  await fetch(`${base}/e/s1?k=${chave}`, { method: 'POST', body: 'oi\r' });
  assert.deepStrictEqual(escrito.at(-1), ['s1', 'oi\r']);
});

test('a janela recebe o que ja tinha saido e depois o que sai ao vivo', async () => {
  const resposta = await fetch(`${base}/f/s1?k=${chave}`);
  const leitor = resposta.body.getReader();
  const primeiro = new TextDecoder().decode((await leitor.read()).value);
  assert.ok(primeiro.includes('ja estava na tela'), primeiro);

  Pip.emitir('s1', 'dados', 'linha nova');
  const segundo = new TextDecoder().decode((await leitor.read()).value);
  assert.ok(segundo.includes('linha nova'), segundo);
  await leitor.cancel();
});

test('microfone, anexo e foto chegam na extensao, so com a chave', async () => {
  const post = (rota, body, k = chave) => fetch(`${base}/${rota}${rota.includes('?') ? '&' : '?'}k=${k}`, { method: 'POST', body });
  assert.strictEqual((await post('m/s1', '', 'chute')).status, 403);
  await post('m/s1');
  assert.deepStrictEqual(escrito.at(-1), ['s1', 'mic']);
  await post('c/s1', JSON.stringify(['/a/Relatório.pdf']));
  assert.deepStrictEqual(escrito.at(-1), ['s1', ['/a/Relatório.pdf']]);
  assert.strictEqual((await post('c/s1', 'nao e json')).status, 400);
  // maior que 1 MB de proposito: foto de tela passa disso
  await post('a/s1?n=' + encodeURIComponent('ação.png'), new Uint8Array(3e6));
  assert.deepStrictEqual(escrito.at(-1), ['s1', 'ação.png', 3e6]);
  assert.strictEqual((await post('a/s1?n=x', new Uint8Array(26 * 1024 * 1024))).status, 413);
});

after(() => Pip.fecharTudo());
