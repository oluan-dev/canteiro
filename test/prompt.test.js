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

test('trecho: selecao do claude vira celulas do campo', () => {
  const cx = P.caixa(tela, 2);
  const c = (x, y) => ({ x, y });
  // "mundo" de 6,2 a 11,2, nos dois sentidos.
  assert.deepStrictEqual(P.trecho(tela, cx, c(6, 2), c(11, 2), 'mundo'), { ini: c(6, 2), fim: c(11, 2) });
  assert.deepStrictEqual(P.trecho(tela, cx, c(11, 2), c(6, 2), 'mundo'), { ini: c(6, 2), fim: c(11, 2) });
  // Duplo clique: as celulas sao a mesma, o texto diz ate onde vai.
  assert.deepStrictEqual(P.trecho(tela, cx, c(8, 2), c(8, 2), 'mundo'), { ini: c(6, 2), fim: c(11, 2) });
  // "linha" aparece duas vezes: vale a que esta debaixo do mouse.
  assert.deepStrictEqual(P.trecho(tela, cx, c(12, 4), c(12, 4), 'linha'), { ini: c(10, 4), fim: c(15, 4) });
  // Espaco marcado na ponta entra junto.
  assert.deepStrictEqual(P.trecho(tela, cx, c(5, 2), c(11, 2), ' mundo'), { ini: c(5, 2), fim: c(11, 2) });
  // Triplo clique: a linha inteira, com o simbolo da frente.
  assert.deepStrictEqual(P.trecho(tela, cx, c(8, 2), c(8, 2), tela[2]), { ini: c(2, 2), fim: c(51, 2) });
  // Atravessando a quebra de linha.
  assert.deepStrictEqual(P.trecho(tela, cx, c(46, 2), c(10, 3), 'texto\n  comprido'), { ini: c(46, 2), fim: c(10, 3) });
});

test('trecho: mouse que solta fora do campo vai ate a ponta; clique so nao marca', () => {
  const cx = P.caixa(tela, 2);
  assert.deepStrictEqual(P.trecho(tela, cx, { x: 10, y: 4 }, { x: 40, y: 6 }, 'linha\n────\n auto'), { ini: { x: 10, y: 4 }, fim: { x: 15, y: 4 } });
  assert.deepStrictEqual(P.trecho(tela, cx, { x: 6, y: 2 }, { x: 3, y: 0 }, ''), { ini: { x: 2, y: 2 }, fim: { x: 6, y: 2 } });
  assert.strictEqual(P.trecho(tela, cx, { x: 6, y: 2 }, { x: 6, y: 2 }, ''), null);
});
