const test = require('node:test');
const assert = require('node:assert');
const P = require('../media/prompt.js');

// Tela tirada do claude 2.1.312 com 60 colunas.
const R = '─'.repeat(60);
const tela = [
  'saida qualquer',
  R,
  '❯ ola mundo isto e um teste de selecao com um texto',
  '  comprido que vai quebrar linha',
  '  segunda linha',
  R,
  '  ⏵⏵ auto mode on',
];

test('acha o campo entre as reguas', () => {
  assert.deepStrictEqual(P.caixa(tela, 3), { topo: 2, fim: 4 });
  assert.strictEqual(P.caixa(tela, 0), null);
  assert.strictEqual(P.caixa(tela, 1), null);
  assert.strictEqual(P.caixa(tela, 6), null);
});

test('posicao bate com o que a seta do claude andou', () => {
  const cx = P.caixa(tela, 2);
  // Medido: 94 setas da ponta ate o comeco; "comprido" comeca em 2,3.
  assert.strictEqual(P.posicao(tela, cx, 2, 2), 0);
  assert.strictEqual(P.posicao(tela, cx, 51, 2), 49);
  assert.strictEqual(P.posicao(tela, cx, 2, 3), 50);
  assert.strictEqual(P.posicao(tela, cx, 15, 4), 94);
  // "texto comprido" atravessando a quebra: 14 caracteres.
  assert.strictEqual(P.posicao(tela, cx, 10, 3) - P.posicao(tela, cx, 46, 2), 14);
});

test('celula fora do texto vai para a ponta mais proxima', () => {
  const cx = P.caixa(tela, 2);
  assert.strictEqual(P.posicao(tela, cx, 0, 3), 50);
  assert.strictEqual(P.posicao(tela, cx, 59, 4), 94);
  assert.strictEqual(P.posicao(tela, cx, 5, 0), 3);
  assert.strictEqual(P.setas(-2), '\x1b[D\x1b[D');
  assert.strictEqual(P.setas(1), '\x1b[C');
});

test('OSC 52 do claude vira texto, com acento; leitura e lixo nao', () => {
  const b64 = Buffer.from('recortar ação', 'utf8').toString('base64');
  assert.strictEqual(P.textoOsc52('c;' + b64), 'recortar ação');
  assert.strictEqual(P.textoOsc52(';' + b64), 'recortar ação');
  assert.strictEqual(P.textoOsc52('c;?'), null);
  assert.strictEqual(P.textoOsc52('c;'), null);
  assert.strictEqual(P.textoOsc52('c;%%%'), null);
});
