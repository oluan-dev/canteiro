const test = require('node:test');
const assert = require('node:assert');
const {
  linhaDeComando, settingsDoRelator, escolherPorta, caminhosParaColar, nomeSeguro,
  migrarEstado, nomeLivre, salvoMaisNovo, recusouRetomar, rodandoAoFundo, canteirosParaReabrir,
  acharPorAlvo,
} = require('../lib.js');

// A duplicacao que apareceu em 19/10: aba adormecida nao contava, e cada
// reload criava outra aba para o mesmo canteiro.
test('nao reabre canteiro que ja tem aba, nem a adormecida', () => {
  const cs = [
    { id: 'k1', nome: 'Pessoal', aberto: true },
    { id: 'k2', nome: 'Trabalho', aberto: true },
    { id: 'k3', nome: 'Fechado', aberto: false },
    { id: 'k4', nome: 'Sumido', aberto: true },
  ];
  // k1 ja montado; k2 com aba adormecida (so o rotulo aparece)
  const r = canteirosParaReabrir(cs, ['k1'], ['Trabalho']);
  assert.deepStrictEqual(r.map(c => c.id), ['k4']);
});

test('sem aba nenhuma, reabre todos os que estavam abertos', () => {
  const cs = [{ id: 'k1', nome: 'A', aberto: true }, { id: 'k2', nome: 'B', aberto: false }];
  assert.deepStrictEqual(canteirosParaReabrir(cs, [], []).map(c => c.id), ['k1']);
  assert.deepStrictEqual(canteirosParaReabrir(null, [], []), []);
});

// Texto copiado da tela em 19/10, quando o painel nasceu morto.
test('reconhece a recusa do claude em retomar a conversa', () => {
  const real = 'No conversation found with session ID: a0000001-0000-4000-8000-000000000001\r\n'
    + 'Resume this session with:\r\n  claude --resume a0000001-0000-4000-8000-000000000001\r\n';
  assert.strictEqual(recusouRetomar(real), true);
  assert.strictEqual(recusouRetomar('tudo certo por aqui'), false);
  assert.strictEqual(recusouRetomar(''), false);
  assert.strictEqual(recusouRetomar(null), false);
});

test('entre o estado do VS Code e o backup, vale o mais recente', () => {
  const a = { quando: 10, canteiros: [{ id: 'a' }] };
  const b = { quando: 20, canteiros: [{ id: 'b' }] };
  assert.strictEqual(salvoMaisNovo(a, b), b);
  assert.strictEqual(salvoMaisNovo(b, a), b);
});

test('backup so entra se o estado do VS Code estiver vazio ou mais velho', () => {
  const cheio = { quando: 5, canteiros: [{ id: 'a' }] };
  assert.strictEqual(salvoMaisNovo(null, cheio), cheio);
  assert.strictEqual(salvoMaisNovo({ canteiros: [] }, cheio), cheio);
  assert.strictEqual(salvoMaisNovo(cheio, null), cheio);
  assert.strictEqual(salvoMaisNovo(cheio, { canteiros: [] }), cheio);
  // sem data dos dois lados: nao troca o que o VS Code tem
  const semData = { canteiros: [{ id: 'x' }] };
  assert.strictEqual(salvoMaisNovo(semData, { canteiros: [{ id: 'y' }] }), semData);
});

let n = 0;
const novoId = () => 'c' + (++n);
const guia = (id, categoria) => ({ id, pasta: 'C:\\IA\\' + id, categoria, raiz: { tipo: 'sessao', id: 's' + id, pasta: 'x' } });

test('estado novo passa inteiro, com guiaAtiva', () => {
  const c = migrarEstado({ canteiros: [{ id: 'k1', nome: 'Trabalho', guias: [guia('g1')], guiaAtiva: 'g1' }] }, novoId);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].nome, 'Trabalho');
  assert.strictEqual(c[0].guiaAtiva, 'g1');
});

test('estado v1 (lista de guias) vira um canteiro so', () => {
  const c = migrarEstado([guia('g1'), guia('g2')], novoId);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].guias.length, 2);
  assert.strictEqual(c[0].guiaAtiva, 'g1');
});

test('cada categoria v2 vira um canteiro com as guias dela', () => {
  const c = migrarEstado({
    categorias: [{ id: 'a', nome: 'pessoal', ultimaGuia: 'g2' }, { id: 'b', nome: 'Trabalho' }],
    guias: [guia('g1', 'a'), guia('g2', 'a'), guia('g3', 'b')],
  }, novoId);
  assert.deepStrictEqual(c.map(x => x.nome), ['pessoal', 'Trabalho']);
  assert.deepStrictEqual(c[0].guias.map(g => g.id), ['g1', 'g2']);
  assert.strictEqual(c[0].guiaAtiva, 'g2');
  assert.strictEqual(c[1].guiaAtiva, 'g3');
});

test('guia de categoria que sumiu nao se perde', () => {
  const c = migrarEstado({
    categorias: [{ id: 'a', nome: 'pessoal' }],
    guias: [guia('g1', 'a'), guia('g9', 'apagada')],
  }, novoId);
  assert.deepStrictEqual(c[0].guias.map(g => g.id), ['g1', 'g9']);
});

test('lembra quais canteiros estavam abertos', () => {
  const c = migrarEstado({
    canteiros: [
      { id: 'k1', nome: 'A', guias: [], aberto: true },
      { id: 'k2', nome: 'B', guias: [], aberto: false },
      { id: 'k3', nome: 'C', guias: [] },
    ],
  }, novoId);
  assert.deepStrictEqual(c.map(x => x.aberto), [true, false, true]);
});

test('estado vazio nao inventa canteiro', () => {
  assert.deepStrictEqual(migrarEstado(null, novoId), []);
  assert.deepStrictEqual(migrarEstado([], novoId), []);
});

test('nome novo nao repete o que ja existe', () => {
  assert.strictEqual(nomeLivre([]), 'Canteiro');
  assert.strictEqual(nomeLivre(['Canteiro']), 'Canteiro 2');
  assert.strictEqual(nomeLivre(['Canteiro', 'Canteiro 2', 'Canteiro 4']), 'Canteiro 3');
});

const UID = 'a0000002-0000-4000-8000-000000000002';

// Forcar o id na abertura dava "Session ID ... is already in use" (medido em
// 19/10). Sessao nova nao leva id nenhum.
test('sessao nova nao leva id; so a retomada leva --resume', () => {
  assert.strictEqual(
    linhaDeComando('claude', 'claude-opus-5-5', 'high', null, UID, false),
    'claude --model claude-opus-5-5 --effort high'
  );
  assert.strictEqual(
    linhaDeComando('claude', '', '', null, UID, true),
    'claude --resume ' + UID
  );
});

test('id que nao e uuid fica de fora da linha de comando', () => {
  assert.strictEqual(linhaDeComando('claude', '', '', null, 'sabc123', true), 'claude');
  assert.strictEqual(linhaDeComando('claude', '', '', null, '', true), 'claude');
  assert.strictEqual(linhaDeComando('claude', '', '', null, 'x; calc', true), 'claude');
});

test('settings extras vao entre aspas simples; caminho com aspa fica de fora', () => {
  assert.strictEqual(
    linhaDeComando('claude', '', '', 'C:\\x\\s.json'),
    "claude --settings 'C:\\x\\s.json'"
  );
  assert.strictEqual(linhaDeComando('claude', '', '', "C:\\a'b\\s.json"), 'claude');
});

test('relator vira status line e os dois hooks, com barra normal', () => {
  const s = settingsDoRelator('C:\\ext\\relator.js');
  assert.strictEqual(s.statusLine.command, 'node "C:/ext/relator.js" status');
  assert.strictEqual(s.hooks.SessionStart[0].hooks[0].command, 'node "C:/ext/relator.js" evento inicio');
  assert.strictEqual(s.hooks.Stop[0].hooks[0].command, 'node "C:/ext/relator.js" evento stop');
  assert.strictEqual(s.hooks.Notification[0].hooks[0].command, 'node "C:/ext/relator.js" evento notification');
});

test('caminho com espaco vai entre aspas, sem espaco vai puro', () => {
  assert.strictEqual(
    caminhosParaColar(['C:\\IA\\Contas Pagar\\nota.pdf', 'C:\\IA\\x.png']),
    '"C:\\IA\\Contas Pagar\\nota.pdf" C:\\IA\\x.png '
  );
  assert.strictEqual(caminhosParaColar([]), '');
});

test('nome solto nao escapa da pasta temporaria', () => {
  assert.strictEqual(nomeSeguro('..\\..\\Windows\\evil.exe'), 'evil.exe');
  assert.strictEqual(nomeSeguro('../../etc/passwd'), 'passwd');
  assert.strictEqual(nomeSeguro('a:b?.png'), 'a_b_.png');
  assert.strictEqual(nomeSeguro('...'), 'arquivo');
  assert.strictEqual(nomeSeguro(''), 'arquivo');
});

test('monta flags so com valores conhecidos', () => {
  assert.strictEqual(linhaDeComando('claude', 'claude-opus-4-8', 'high'), 'claude --model claude-opus-4-8 --effort high');
  assert.strictEqual(linhaDeComando('claude', 'opus', 'high'), 'claude --model opus --effort high');
  assert.strictEqual(linhaDeComando('claude', 'claude-opus-9-9', ''), 'claude');
  assert.strictEqual(linhaDeComando('claude', '', ''), 'claude');
  assert.strictEqual(linhaDeComando('', 'opus', 'high'), '');
});

test('valor estranho nao entra na linha de comando', () => {
  assert.strictEqual(linhaDeComando('claude', 'opus; rm -rf ~', 'high & calc'), 'claude');
  assert.strictEqual(linhaDeComando('claude', 'OPUS', 'Max'), 'claude');
});

test('escolhe a porta da janela certa, viva e mais recente', () => {
  const vivo = pid => pid !== 99;
  const locks = [
    { porta: '1111', pid: 1, pastas: ['c:\\outro'], quando: 50 },
    { porta: '2222', pid: 2, pastas: ['c:\\Users\\dev\\IA'], quando: 10 },
    { porta: '3333', pid: 3, pastas: ['C:\\USERS\\DEV\\IA'], quando: 20 },
    { porta: '4444', pid: 99, pastas: ['c:\\Users\\dev\\IA'], quando: 30 },
  ];
  assert.strictEqual(escolherPorta(locks, ['C:\\Users\\dev\\IA'], vivo), '3333');
});

test('sem lock que bata devolve null', () => {
  assert.strictEqual(escolherPorta([], ['C:\\x'], () => true), null);
  assert.strictEqual(escolherPorta([{ porta: '1', pid: 1, pastas: ['c:\\y'], quando: 1 }], ['C:\\x'], () => true), null);
});

const VIVAS = [
  { id: 'smv1', nome: '\u2733 Revisar caixa', pasta: 'c:\Users\dev\IA\Financeiro', conversa: 'a0000003-0000-4000-8000-000000000003' },
  { id: 'smv2', nome: '\u2733 Contas a pagar', pasta: 'c:\Users\dev\IA\Financeiro', conversa: 'a0000004-0000-4000-8000-000000000004' },
  { id: 'smv3', nome: '\u25d1 Assistente e sess\u00f5es Claude Code', pasta: 'c:\Users\dev\IA\projeto-b', conversa: 'a0000005-0000-4000-8000-000000000005' },
];

test('acha a sessao pelo nome como ele fala, com e sem acento', () => {
  assert.strictEqual(acharPorAlvo(VIVAS, 'caixa').id, 'smv1');
  assert.strictEqual(acharPorAlvo(VIVAS, 'sessoes').id, 'smv3');
  assert.strictEqual(acharPorAlvo(VIVAS, 'Sess\u00f5es Claude').id, 'smv3');
});

test('id do painel, da conversa e o comeco dela ganham do nome', () => {
  assert.strictEqual(acharPorAlvo(VIVAS, 'smv2').id, 'smv2');
  assert.strictEqual(acharPorAlvo(VIVAS, 'a0000004').id, 'smv2');
  assert.strictEqual(acharPorAlvo(VIVAS, 'a0000005-0000-4000-8000-000000000005').id, 'smv3');
});

test('duas sessoes do mesmo projeto nao sao escolhidas no palpite', () => {
  const r = acharPorAlvo(VIVAS, 'financeiro');
  assert.deepStrictEqual(r.ambiguo.map(s => s.id), ['smv1', 'smv2']);
  assert.strictEqual(acharPorAlvo(VIVAS, 'planka'), null);
  assert.strictEqual(acharPorAlvo(VIVAS, ''), null);
});

// Texto medido na tela em 20/10: ao recarregar o VS Code, a conversa
// seguia viva em segundo plano e o --resume foi recusado.
test('reconhece conversa viva ao fundo e devolve o id para o attach', () => {
  const real = 'That session is running in the background (704dec8f). Run `claude attach 704dec8f`'
    + ' to open it, or `claude stop 704dec8f` first to resume it here.'
    + ' Add --fork-session to branch off a copy instead.\r\n';
  assert.strictEqual(rodandoAoFundo(real), '704dec8f');
  assert.strictEqual(rodandoAoFundo('nada a ver'), '');
  assert.strictEqual(rodandoAoFundo(null), '');
});

test('caminho com caractere de controle nao vai para o terminal', () => {
  assert.strictEqual(caminhosParaColar(['C:\\x\u001b[201~rm.txt', 'C:\\ok.txt']), 'C:\\ok.txt ');
});
