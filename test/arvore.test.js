const test = require('node:test');
const assert = require('node:assert');
const A = require('../media/arvore.js');

test('dividir a raiz cria divisao com as duas sessoes', () => {
  const s1 = A.sessao('C:\\IA\\ONU');
  const s2 = A.sessao('C:\\IA\\ONU');
  const raiz = A.dividir(s1, s1.id, 'linha', s2);
  assert.strictEqual(raiz.tipo, 'divisao');
  assert.strictEqual(raiz.eixo, 'linha');
  assert.deepStrictEqual(A.sessoes(raiz).map(s => s.id), [s1.id, s2.id]);
});

test('dividir sessao funda mantem o resto da arvore', () => {
  const a = A.sessao('x'), b = A.sessao('x'), c = A.sessao('x');
  let raiz = A.dividir(a, a.id, 'linha', b);
  raiz = A.dividir(raiz, b.id, 'coluna', c);
  assert.deepStrictEqual(A.sessoes(raiz).map(s => s.id), [a.id, b.id, c.id]);
  assert.strictEqual(raiz.filhos[1].eixo, 'coluna');
  assert.ok(A.valida(raiz));
});

test('fechar sobe o irmao no lugar do pai', () => {
  const a = A.sessao('x'), b = A.sessao('x'), c = A.sessao('x');
  let raiz = A.dividir(a, a.id, 'linha', b);
  raiz = A.dividir(raiz, b.id, 'coluna', c);
  raiz = A.fechar(raiz, b.id);
  assert.deepStrictEqual(A.sessoes(raiz).map(s => s.id), [a.id, c.id]);
  assert.strictEqual(raiz.filhos[1].id, c.id);
});

test('fechar a ultima sessao devolve null', () => {
  const a = A.sessao('x');
  assert.strictEqual(A.fechar(a, a.id), null);
});

test('fechar um dos dois filhos da raiz devolve o outro como raiz', () => {
  const a = A.sessao('x'), b = A.sessao('x');
  const raiz = A.dividir(a, a.id, 'linha', b);
  assert.strictEqual(A.fechar(raiz, a.id).id, b.id);
});

test('sessao guarda modelo e esforco, vazio quando nao vem', () => {
  const a = A.sessao('x', { modelo: 'opus', esforco: 'high' });
  const b = A.sessao('x');
  assert.strictEqual(a.modelo, 'opus');
  assert.strictEqual(a.esforco, 'high');
  assert.strictEqual(b.modelo, '');
  assert.ok(A.valida(a) && A.valida(b));
  // estado salvo pela v0.1, sem os campos novos, continua valido
  assert.ok(A.valida({ tipo: 'sessao', id: 's1', pasta: 'x' }));
  assert.strictEqual(A.valida({ tipo: 'sessao', id: 's1', pasta: 'x', modelo: 3 }), false);
});

test('sessao nasce sem nome proprio e aceita um depois', () => {
  const s = A.sessao('C:\\IA\\Meu Desktop');
  assert.strictEqual(s.nome, '');
  assert.ok(A.valida(s));
  s.nome = 'grafo';
  assert.ok(A.valida(s));
  // estado salvo antes deste campo continua valido
  assert.ok(A.valida({ tipo: 'sessao', id: 's1', pasta: 'x' }));
  assert.strictEqual(A.valida({ tipo: 'sessao', id: 's1', pasta: 'x', nome: 7 }), false);
});

test('titulo do terminal vira nome quando e um nome de verdade', () => {
  assert.strictEqual(A.nomeDeTitulo('grafo do vault'), 'grafo do vault');
  assert.strictEqual(A.nomeDeTitulo('  Conciliação Santander  '), 'Conciliação Santander');
});

test('titulo que e caminho ou rotulo generico nao vira nome', () => {
  assert.strictEqual(A.nomeDeTitulo('C:\\Users\\dev\\IA'), '');
  assert.strictEqual(A.nomeDeTitulo('/home/luan/ia'), '');
  assert.strictEqual(A.nomeDeTitulo('Claude Code'), '');
  assert.strictEqual(A.nomeDeTitulo('claude code'), '');
  assert.strictEqual(A.nomeDeTitulo('Windows PowerShell'), '');
  assert.strictEqual(A.nomeDeTitulo(''), '');
  assert.strictEqual(A.nomeDeTitulo(null), '');
  assert.strictEqual(A.nomeDeTitulo('x'.repeat(61)), '');
});

test('reordenar move a guia para antes ou depois do alvo', () => {
  const l = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepStrictEqual(A.reordenar(l, 'c', 'a', true).map(x => x.id), ['c', 'a', 'b']);
  assert.deepStrictEqual(A.reordenar(l, 'a', 'c', false).map(x => x.id), ['b', 'c', 'a']);
  assert.deepStrictEqual(A.reordenar(l, 'a', 'b', true).map(x => x.id), ['a', 'b', 'c']);
});

test('reordenar com id desconhecido nao mexe na lista', () => {
  const l = [{ id: 'a' }, { id: 'b' }];
  assert.deepStrictEqual(A.reordenar(l, 'a', 'a', true).map(x => x.id), ['a', 'b']);
  assert.deepStrictEqual(A.reordenar(l, 'z', 'a', true).map(x => x.id), ['a', 'b']);
  assert.deepStrictEqual(A.reordenar(l, 'a', 'z', true).map(x => x.id), ['a', 'b']);
});

test('valida recusa estado corrompido', () => {
  assert.strictEqual(A.valida(null), false);
  assert.strictEqual(A.valida({ tipo: 'divisao', eixo: 'linha', filhos: [] }), false);
  assert.strictEqual(A.valida({ tipo: 'sessao', id: 1, pasta: 'x' }), false);
});

// O caso da tela do usuario em 20/10: 2x2 empilhado (uma linha em cima, outra
// embaixo) prende a altura das duas colunas no mesmo divisor. Mover um painel
// para a borda de baixo do vizinho refaz a arvore como duas colunas, e cada
// coluna passa a ter divisor proprio.
test('mover para a borda refaz a divisao daquele lado', () => {
  const s = n => ({ tipo: 'sessao', id: n, pasta: 'c:/x' });
  const linha = (a, b) => ({ tipo: 'divisao', id: 'd' + a.id + b.id, eixo: 'linha', tam: 50, filhos: [a, b] });
  const raiz = { tipo: 'divisao', id: 'r', eixo: 'coluna', tam: 50, filhos: [linha(s('a'), s('b')), linha(s('c'), s('d'))] };

  // Dois movimentos: cada painel de baixo desce para junto do de cima.
  const meio = A.mover(raiz, 'c', 'a', 'baixo');
  const nova = A.mover(meio, 'd', 'b', 'baixo');
  assert.strictEqual(nova.eixo, 'linha');
  const [esq, dir] = nova.filhos;
  assert.strictEqual(esq.eixo, 'coluna');
  assert.deepStrictEqual(A.sessoes(esq).map(x => x.id), ['a', 'c']);
  assert.deepStrictEqual(A.sessoes(dir).map(x => x.id), ['b', 'd']);
});

test('centro troca as duas sessoes de lugar, raiz inclusive', () => {
  const s = n => ({ tipo: 'sessao', id: n, pasta: 'c:/x' });
  const raiz = { tipo: 'divisao', id: 'r', eixo: 'linha', tam: 30, filhos: [s('a'), s('b')] };
  const nova = A.mover(raiz, 'a', 'b', 'centro');
  assert.deepStrictEqual(nova.filhos.map(x => x.id), ['b', 'a']);
  assert.strictEqual(nova.tam, 30); // o tamanho e do divisor, nao da sessao

  const soA = s('a');
  const r2 = { tipo: 'divisao', id: 'r', eixo: 'linha', tam: 50, filhos: [soA, s('b')] };
  assert.strictEqual(A.mover(r2, 'b', 'a', 'cima').tipo, 'divisao');
});

test('mover para si mesmo ou para id inexistente nao mexe na arvore', () => {
  const s = n => ({ tipo: 'sessao', id: n, pasta: 'c:/x' });
  const raiz = { tipo: 'divisao', id: 'r', eixo: 'linha', tam: 50, filhos: [s('a'), s('b')] };
  assert.strictEqual(A.mover(raiz, 'a', 'a', 'direita'), raiz);
  assert.strictEqual(A.mover(raiz, 'a', 'zzz', 'direita'), raiz);
  assert.strictEqual(A.mover(s('a'), 'a', 'a', 'centro').id, 'a');
});

// ---------- sessao mudando de guia ----------

const guia = (id, raiz) => ({ id, nome: 'Guia ' + id, pasta: '/p/' + id, raiz });
const no = id => ({ tipo: 'sessao', id, pasta: '/p/' + id, conversa: 'c-' + id });
const par = (a, b) => ({ tipo: 'divisao', id: 'd' + a + b, eixo: 'linha', tam: 50, filhos: [no(a), no(b)] });
const ids = g => A.sessoes(g.raiz).map(s => s.id);

test('sessao entra em outra guia e a guia de origem segue com as irmas', () => {
  const t = A.tirarSessao([guia('g1', par('a', 'b')), guia('g2', no('c'))], 'a');
  const g = A.porSessao(t.guias, t, { guia: 'g2' });
  assert.strictEqual(g.id, 'g2');
  assert.deepStrictEqual(t.guias.map(ids), [['b'], ['c', 'a']]);
  assert.strictEqual(A.achar(g.raiz, 'a').no.conversa, 'c-a');
  assert.ok(t.guias.every(x => A.valida(x.raiz)));
});

test('zona diz de que lado do alvo ela entra', () => {
  const t = A.tirarSessao([guia('g1', no('a')), guia('g2', par('c', 'd'))], 'a');
  const g = A.porSessao(t.guias, t, { guia: 'g2', alvo: 'd', zona: 'cima' });
  assert.deepStrictEqual(ids(g), ['c', 'a', 'd']);
  assert.strictEqual(A.achar(g.raiz, 'a').pai.eixo, 'coluna');
  assert.deepStrictEqual(t.guias.map(x => x.id), ['g2']);   // g1 esvaziou
});

test('sem guia de destino vira guia propria; a ultima da guia leva a guia inteira', () => {
  const t = A.tirarSessao([guia('g1', par('a', 'b'))], 'a');
  const nova = A.porSessao(t.guias, t);
  assert.notStrictEqual(nova.id, 'g1');
  assert.strictEqual(nova.nome, 'Guia g1');
  assert.deepStrictEqual(t.guias.map(ids), [['b'], ['a']]);

  const u = A.tirarSessao([guia('g9', no('z'))], 'z');
  const outroCanteiro = [];
  assert.strictEqual(A.porSessao(outroCanteiro, u).id, 'g9');
  assert.deepStrictEqual(u.guias, []);
  assert.deepStrictEqual(outroCanteiro.map(ids), [['z']]);
});

test('sessao desconhecida nao mexe em nada', () => {
  assert.strictEqual(A.tirarSessao([guia('g1', no('a'))], 'zzz'), null);
});
