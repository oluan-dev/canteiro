const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { criar } = require('../mudanca.js');

// Duas janelas na mesma pasta; `correio` entrega tudo o que estiver na caixa.
function duas(opcoes = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudanca-'));
  const passos = [];
  const janela = (pid, suas) => {
    fs.writeFileSync(path.join(dir, '_vivas-' + pid + '.json'),
      JSON.stringify({ pid, quando: Date.now(), canteiros: [{ id: 'k' + pid, nome: 'C' + pid }] }));
    return criar({
      dir, pid, espera: 30,
      copia: id => (suas.has(id) ? { no: { id }, de: { nome: 'G' } } : null),
      receber: r => { passos.push(pid + ' guarda'); if (opcoes.recusa) return false; suas.add(r.id); return true; },
      soltar: id => { passos.push(pid + ' solta'); suas.delete(id); },
      avisar: () => passos.push(pid + ' avisa'),
    });
  };
  const s1 = new Set(['a']), s2 = new Set();
  const j1 = janela(1, s1), j2 = janela(2, s2);
  return { dir, passos, s1, s2, j1, j2, correio: () => { for (let i = 0; i < 4; i++) { j1.varrer(); j2.varrer(); } } };
}
const dormir = ms => new Promise(r => setTimeout(r, ms));

test('levar: a outra guarda antes de esta soltar', async () => {
  const m = duas();
  assert.deepStrictEqual(m.j1.janelas().map(j => j.pid), [2]);
  assert.ok(m.j1.levar('a', 2, 'k2'));
  m.correio();
  await dormir(60);
  assert.deepStrictEqual(m.passos, ['2 guarda', '1 solta']);
  assert.deepStrictEqual([[...m.s1], [...m.s2]], [[], ['a']]);
  assert.deepStrictEqual(fs.readdirSync(m.dir).filter(n => n.startsWith('_muda')), []);
});

test('pedir (arrasto): a dona manda a sessao para quem pediu', async () => {
  const m = duas();
  m.j2.pedir('a', 'k2', { guia: 'g' });
  m.correio();
  await dormir(60);
  assert.deepStrictEqual(m.passos, ['2 guarda', '1 solta']);
});

test('recusada ou sem resposta: a sessao fica onde estava e avisa', async () => {
  const m = duas({ recusa: true });
  m.j1.levar('a', 2, 'k2');
  m.correio();
  await dormir(60);
  assert.deepStrictEqual(m.passos, ['2 guarda', '1 avisa']);
  assert.ok(m.s1.has('a'));
});

test('janela fechada ou de versao antiga nao aparece', () => {
  const m = duas();
  fs.writeFileSync(path.join(m.dir, '_vivas-3.json'), JSON.stringify({ pid: 3, quando: Date.now() }));
  fs.writeFileSync(path.join(m.dir, '_vivas-4.json'), JSON.stringify({ pid: 4, quando: Date.now() - 60000, canteiros: [] }));
  assert.deepStrictEqual(m.j1.janelas().map(j => j.pid), [2]);
});
