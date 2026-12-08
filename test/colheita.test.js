const test = require('node:test');
const assert = require('node:assert');
const { resumoDaConversa, planoDaFaxina, juntarCanteiros, horaDaFaxina } = require('../lib.js');
const A = require('../media/arvore.js');

const linha = o => JSON.stringify(o);
const pedidoDe = (texto, ts) => linha({ type: 'user', timestamp: ts, message: { role: 'user', content: texto } });
const falaDe = texto => linha({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: texto }] } });

// Forma do .jsonl do claude, com o fim de verdade de uma conversa de 26/11.
test('onde parou: ultimo pedido digitado e ultima linha do claude, sem markdown', () => {
  const texto = [
    '{"type":"user","message":{"content":"pedaco cortado',                 // comeco do pedaco lido
    pedidoDe('sobe a versão nova', '2026-11-26T15:00:00Z'),
    linha({ type: 'user', timestamp: '2026-11-26T15:01:00Z', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    pedidoDe('<command-name>/clear</command-name>', '2026-11-26T15:02:00Z'),
    falaDe('Como eu conferi: os 86 testes passaram.\n\n**Próximo passo (1 min):** recarregue a janela.\n```\nnpm test\n```'),
    linha({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }),
  ].join('\n');
  const r = resumoDaConversa(texto);
  assert.strictEqual(r.pedido, Date.parse('2026-11-26T15:00:00Z'));
  assert.strictEqual(r.fala, 'Próximo passo (1 min): recarregue a janela.');
  assert.strictEqual(r.pergunta, false);
});

test('onde parou: pergunta no fim e pedido com imagem anexada', () => {
  const texto = [
    linha({ type: 'user', timestamp: '2026-11-25T10:00:00Z', message: { content: [{ type: 'image' }, { type: 'text', text: 'olha isso' }] } }),
    falaDe('- Consertar um teste antigo.\n\nQual destes você resolve primeiro?'),
    linha({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'de um subagente' }] } }),
  ].join('\n');
  const r = resumoDaConversa(texto);
  assert.strictEqual(r.pedido, Date.parse('2026-11-25T10:00:00Z'));
  assert.strictEqual(r.fala, 'Qual destes você resolve primeiro?');
  assert.strictEqual(r.pergunta, true);
  assert.deepStrictEqual(resumoDaConversa(''), { pedido: null, fala: '', pergunta: false });
});

test('parada: 7 dias sem pedido e sem clique; clique recente tira de parada', () => {
  const agora = Date.parse('2026-11-27T12:00:00Z');
  const dia = 86400000;
  assert.strictEqual(A.parada({}, agora - 15 * dia, agora, 7), 15);
  assert.strictEqual(A.parada({ usada: agora - dia }, agora - 15 * dia, agora, 7), 0);
  assert.strictEqual(A.parada({}, agora - 6 * dia, agora, 7), 0);
  assert.strictEqual(A.parada({}, null, agora, 7), 0);   // sem data: fica na barra
});

// Os canteiros do usuario em 27/11: 10 vazios, ERP 3 vezes, Skills para Nina 2
// (um deles vazio).
test('faxina: vazios para apagar e repetidos para juntar, sem misturar', () => {
  const g = n => Array.from({ length: n }, (_, i) => ({ id: 'g' + i }));
  const cs = [
    { id: 'a', nome: 'ERP', guias: g(2) }, { id: 'b', nome: 'Canteiro 2', guias: [] },
    { id: 'c', nome: 'ERP', guias: g(1) }, { id: 'd', nome: '✳ Skills para Nina', guias: [] },
    { id: 'e', nome: '✳ Skills para Nina', guias: g(1) }, { id: 'f', nome: 'erp ', guias: g(2) },
  ];
  const p = planoDaFaxina(cs);
  assert.deepStrictEqual(p.vazios.map(c => c.id), ['b', 'd']);
  assert.deepStrictEqual(p.repetidos, [{ nome: 'ERP', ids: ['a', 'c', 'f'], pastas: 5 }]);
});

test('juntar: fica o da lista, recebe as pastas, e diz para onde foi cada um', () => {
  const cs = [
    { id: 'a', nome: 'ERP', guias: [{ id: 'g1' }] },
    { id: 'b', nome: 'Pessoal', guias: [] },
    { id: 'c', nome: 'ERP', naLista: true, guias: [{ id: 'g2' }] },
  ];
  const r = juntarCanteiros(cs, ['a', 'c']);
  assert.deepStrictEqual(r.canteiros.map(c => c.id), ['b', 'c']);
  assert.deepStrictEqual(r.alvo.guias.map(g => g.id), ['g2', 'g1']);
  assert.strictEqual(r.para.get('a'), 'c');
});

test('faxina: sexta depois das 14 h, uma vez por dia', () => {
  const sexta = new Date(2026, 10, 27, 15, 0);   // 27/11/2026 e sexta
  assert.strictEqual(horaDaFaxina(sexta, '2026-11-20'), true);
  assert.strictEqual(horaDaFaxina(sexta, '2026-11-27'), false);
  assert.strictEqual(horaDaFaxina(new Date(2026, 10, 27, 9, 0), ''), false);
  assert.strictEqual(horaDaFaxina(new Date(2026, 10, 26, 15, 0), ''), false);
});
