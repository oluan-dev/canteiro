const test = require('node:test');
const assert = require('node:assert');
const {
  linhaDeComando, settingsDoRelator, escolherPorta, caminhosParaColar, nomeSeguro,
  migrarEstado, nomeLivre, salvoMaisNovo, recusouRetomar, rodandoAoFundo, canteirosParaReabrir,
  acharPorAlvo, numerar, podeSubir, freioAbrir, reordenarNoLugar, paraFechar,
} = require('../lib.js');

// A duplicacao que o usuario viu em 19/10: aba adormecida nao contava, e cada
// reload criava outra aba para o mesmo canteiro.
test('nao reabre canteiro que ja tem aba, nem a adormecida', () => {
  const cs = [
    { id: 'k1', nome: 'Pessoal', aberto: true },
    { id: 'k2', nome: 'ERP', aberto: true },
    { id: 'k3', nome: 'Fechado', aberto: false },
    { id: 'k4', nome: 'Sumido', aberto: true },
  ];
  // k1 ja montado; k2 com aba adormecida (so o rotulo aparece)
  const r = canteirosParaReabrir(cs, ['k1'], ['ERP']);
  assert.deepStrictEqual(r.map(c => c.id), ['k4']);
});

test('sem aba nenhuma, reabre todos os que estavam abertos', () => {
  const cs = [{ id: 'k1', nome: 'A', aberto: true }, { id: 'k2', nome: 'B', aberto: false }];
  assert.deepStrictEqual(canteirosParaReabrir(cs, [], []).map(c => c.id), ['k1']);
  assert.deepStrictEqual(canteirosParaReabrir(null, [], []), []);
});

// Texto copiado da tela do usuario em 19/10, quando o painel nasceu morto.
test('reconhece a recusa do claude em retomar a conversa', () => {
  const real = 'No conversation found with session ID: a0000006-0000-4000-8000-000000000006\r\n'
    + 'Resume this session with:\r\n  claude --resume a0000006-0000-4000-8000-000000000006\r\n';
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
  const c = migrarEstado({ canteiros: [{ id: 'k1', nome: 'ERP', guias: [guia('g1')], guiaAtiva: 'g1' }] }, novoId);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].nome, 'ERP');
  assert.strictEqual(c[0].guiaAtiva, 'g1');
});

test('grupo recolhido na aba unica sobrevive; sem o campo conta como aberto', () => {
  const c = migrarEstado({ canteiros: [
    { id: 'k1', nome: 'A', guias: [], listaAberta: false },
    { id: 'k2', nome: 'B', guias: [] },
  ] }, novoId);
  assert.deepStrictEqual(c.map(x => x.listaAberta), [false, true]);
});

test('estado v1 (lista de guias) vira um canteiro so', () => {
  const c = migrarEstado([guia('g1'), guia('g2')], novoId);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].guias.length, 2);
  assert.strictEqual(c[0].guiaAtiva, 'g1');
});

test('cada categoria v2 vira um canteiro com as guias dela', () => {
  const c = migrarEstado({
    categorias: [{ id: 'a', nome: 'pessoal', ultimaGuia: 'g2' }, { id: 'b', nome: 'ERP' }],
    guias: [guia('g1', 'a'), guia('g2', 'a'), guia('g3', 'b')],
  }, novoId);
  assert.deepStrictEqual(c.map(x => x.nome), ['pessoal', 'ERP']);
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

const UID = 'a0000007-0000-4000-8000-000000000007';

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

test('Fable 5.2 vira --model (estava fora da lista ate 10/11)', () => {
  assert.strictEqual(
    linhaDeComando('claude', 'claude-fable-5-2', '', null, '', false),
    'claude --model claude-fable-5-2'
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
    caminhosParaColar(['C:\\IA\\Financeiro Empresa\\nota.pdf', 'C:\\IA\\x.png']),
    '"C:\\IA\\Financeiro Empresa\\nota.pdf" C:\\IA\\x.png '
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
  { id: 'smv1', nome: '\u2733 Revisar caixa da Maria', pasta: 'c:\Users\dev\IA\Financeiro Empresa', conversa: 'a0000003-0000-4000-8000-000000000003' },
  { id: 'smv2', nome: '\u2733 Contas a pagar', pasta: 'c:\Users\dev\IA\Financeiro Empresa', conversa: 'a0000004-0000-4000-8000-000000000004' },
  { id: 'smv3', nome: '\u25d1 Nina e sess\u00f5es Claude Code', pasta: 'c:\Users\dev\IA\Meu Desktop', conversa: 'a0000005-0000-4000-8000-000000000005' },
];

test('acha a sessao pelo nome como ele fala, com e sem acento', () => {
  assert.strictEqual(acharPorAlvo(VIVAS, 'maria').id, 'smv1');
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

// Texto medido na tela do usuario em 20/10: ao recarregar o VS Code, a conversa
// seguia viva em segundo plano e o --resume foi recusado.
test('reconhece conversa viva ao fundo e devolve o id para o attach', () => {
  const real = 'That session is running in the background (704dec8f). Run `claude attach 704dec8f`'
    + ' to open it, or `claude stop 704dec8f` first to resume it here.'
    + ' Add --fork-session to branch off a copy instead.\r\n';
  assert.strictEqual(rodandoAoFundo(real), '704dec8f');
  assert.strictEqual(rodandoAoFundo('nada a ver'), '');
  assert.strictEqual(rodandoAoFundo(null), '');
});

test('numera as sessoes de 1 em diante e nunca reusa numero', () => {
  const s = id => ({ tipo: 'sessao', id });
  const cs = [
    { guias: [{ raiz: { tipo: 'divisao', filhos: [s('a'), s('b')] } }] },
    { guias: [{ raiz: s('c') }] },
  ];
  const mapa = new Map();
  let r = numerar(cs, mapa, 1);
  assert.deepStrictEqual([mapa.get('a'), mapa.get('b'), mapa.get('c')], [1, 2, 3]);
  assert.strictEqual(r.mudou, true);
  // webview manda de novo sem o num (ainda nao recebeu): mantem o mesmo
  cs[1].guias[0].raiz = s('c');
  r = numerar(cs, mapa, r.proximo);
  assert.strictEqual(cs[1].guias[0].raiz.num, 3);
  // fecha a 3, abre outra: vira 4, nao 3
  cs[1].guias[0].raiz = s('d');
  r = numerar(cs, mapa, r.proximo);
  assert.strictEqual(cs[1].guias[0].raiz.num, 4);
  // recarregar: numero gravado vale, mapa novo
  const novo = new Map();
  numerar(cs, novo, 1);
  assert.strictEqual(novo.get('d'), 4);
  assert.strictEqual(acharPorAlvo([{ id: 'x', num: 4 }, { id: 'y', num: 14 }], '#4').id, 'x');
  assert.strictEqual(acharPorAlvo([{ id: 'x', num: 4 }], '5'), null);
});

test('caminho clicado: nome solto acha na pasta de perto, depois nas subpastas', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { resolverCaminho, ehTexto } = require('../lib.js');
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-cam-'));
  const final = path.join(raiz, 'clientes', 'leste sudeste', 'final');
  fs.mkdirSync(final, { recursive: true });
  fs.writeFileSync(path.join(final, 'Timbrado.docx'), 'x');
  fs.writeFileSync(path.join(raiz, 'nota.md'), 'x');

  // pasta escrita na tela logo acima
  assert.strictEqual(resolverCaminho('Timbrado.docx', raiz, [final]).cheio, path.join(final, 'Timbrado.docx'));
  // sem pasta de perto: procura nas subpastas da sessao
  assert.strictEqual(resolverCaminho('Timbrado.docx', raiz).cheio, path.join(final, 'Timbrado.docx'));
  // relativo a sessao, com linha
  const r = resolverCaminho('nota.md:12', raiz);
  assert.deepStrictEqual([r.cheio, r.linha], [path.join(raiz, 'nota.md'), 12]);
  // absoluto e pasta com espaco
  assert.strictEqual(resolverCaminho(final + path.sep, '').cheio, final);
  // nao existe
  assert.strictEqual(resolverCaminho('sumiu.docx', raiz, [final]), null);
  assert.strictEqual(resolverCaminho(path.join(raiz, 'nao', 'tem.md'), raiz), null);

  assert.strictEqual(ehTexto('a.md'), true);
  assert.strictEqual(ehTexto('a.docx'), false);
  assert.strictEqual(ehTexto('a.pdf'), false);
});

test('freio: tres sessoes novas em 15 s passam, a quarta espera', () => {
  const agora = 100000;
  assert.ok(podeSubir([], agora, 0).ok);
  assert.ok(podeSubir([agora - 1000, agora - 2000], agora, 2).ok);
  assert.strictEqual(podeSubir([agora - 1000, agora - 2000, agora - 3000], agora, 3).ok, false);
  // passou a janela: libera de novo
  assert.ok(podeSubir([agora - 16000, agora - 17000, agora - 18000], agora, 3).ok);
});

test('freio: teto de sessoes vivas segura mesmo sem rajada', () => {
  const r = podeSubir([], 0, 20);
  assert.strictEqual(r.ok, false);
  assert.match(r.motivo, /20 sessões/);
  assert.ok(podeSubir([], 0, 5, { teto: 6 }).ok);
});

test('freio: as 16 juntas de 30/10 teriam parado na quarta', () => {
  const inicios = [];
  let subiram = 0;
  for (let i = 0; i < 16; i++) {
    const agora = 1000 + i * 250;   // 16 pedidos em 4 s, como no log
    if (podeSubir(inicios, agora, subiram).ok) { inicios.push(agora); subiram++; }
  }
  assert.strictEqual(subiram, 3);
});

test('freio: 16 pedidos simultaneos (o incidente de 30/10) soltam so 3', async () => {
  const inicios = [];
  const lento = () => new Promise(r => setTimeout(() => r([]), 20));   // servidor responde depois
  const pedidos = Array.from({ length: 16 }, (_, i) =>
    freioAbrir({ id: 's' + i, inicios, vivas: 0, teto: 20, perguntarVivas: lento, agora: 1000 }));
  const r = await Promise.all(pedidos);
  assert.strictEqual(r.filter(x => x.ok).length, 3);
  assert.match(r.find(x => !x.ok).motivo, /limite 3/);
});

test('freio: reload reanexa tudo que ja roda no servidor, sem segurar', async () => {
  const inicios = [];
  const ids = Array.from({ length: 10 }, (_, i) => 's' + i);
  const servidor = () => new Promise(r => setTimeout(() => r(ids), 20));
  const r = await Promise.all(ids.map(id =>
    freioAbrir({ id, inicios, vivas: 0, teto: 20, perguntarVivas: servidor, agora: 1000 })));
  assert.ok(r.every(x => x.ok));
  assert.strictEqual(inicios.length, 0);   // reanexo nao gasta vaga
});

test('ordem dos canteiros: os da lista trocam, os de fora ficam no lugar', () => {
  const l = ['a', 'X', 'b', 'c', 'Y'].map(id => ({ id }));
  const r = reordenarNoLugar(l, ['c', 'a', 'b']);
  assert.deepStrictEqual(r.map(c => c.id), ['c', 'X', 'a', 'b', 'Y']);
  // so parte dos canteiros na lista: troca so entre eles
  assert.deepStrictEqual(reordenarNoLugar(l, ['c', 'a']).map(c => c.id), ['c', 'X', 'b', 'a', 'Y']);
  // id desconhecido: nao mexe
  assert.strictEqual(reordenarNoLugar(l, ['c', 'a', 'z']), l);
});

test('teto cheio: lista as paradas ha mais tempo primeiro, a mais parada marcada', () => {
  const agora = 10 * 3600000, MIN = 60000;
  const itens = paraFechar([
    { id: 'a', ultimo: agora - 5 * MIN, rotulo: '#3 xcloud' },
    { id: 'b', ultimo: agora - 130 * MIN, rotulo: '' },
    { id: 'c', ultimo: agora - 10000, rotulo: '#9 nina' },
  ], new Map([['b', '#7 chatbot-oluan']]), agora);
  assert.deepStrictEqual(itens.map(i => i.id), ['b', 'a', 'c']);
  assert.deepStrictEqual(itens.map(i => i.picked), [true, false, false]);
  assert.strictEqual(itens[0].label, '#7 chatbot-oluan');
  assert.deepStrictEqual(itens.map(i => i.description), ['parada há 2 h 10 min', 'parada há 5 min', 'mexeu agora']);
});

test('imagem colada sai da conversa pelo numero', () => {
  const { imagemColada } = require('../lib');
  const img = (t, d) => ({ type: 'image', source: { type: 'base64', media_type: t, data: d } });
  const l = JSON.stringify({ imagePasteIds: [3, 4], message: { content: [{ type: 'text', text: 'x' }, img('image/png', 'AA'), img('image/jpeg', 'BB')] } });
  assert.deepStrictEqual(imagemColada(l, 4), { dado: 'BB', ext: 'jpg' });
  assert.deepStrictEqual(imagemColada(l, 3), { dado: 'AA', ext: 'png' });
  assert.strictEqual(imagemColada(l, 1), null);
  assert.strictEqual(imagemColada('{"imagePasteIds"', 1), null);
  assert.strictEqual(imagemColada(JSON.stringify({ imagePasteIds: [1], message: { content: 'x' } }), 1), null);
});
