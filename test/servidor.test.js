// A promessa do servidor de sessoes: recarregar a janela do VS Code derruba
// quem olha, nunca o processo. Aqui o "reload" e fechar o fluxo e voltar.
// O node-pty de verdade nao carrega fora do VS Code, entao entra um de mentira
// que faz o que importa: guardar o que escreveram e cuspir o que mandarmos.
const { test, after } = require('node:test');
const assert = require('node:assert');
const Servidor = require('../servidor.js');

const CHAVE = 'chave-de-teste';
const abertos = [];

const ptyFalso = {
  spawn(shell, args, o) {
    const p = {
      shell, args, cwd: o.cwd, cols: o.cols, rows: o.rows,
      escrito: '', vivo: true, _dados: null, _saiu: null,
      onData(cb) { p._dados = cb; },
      onExit(cb) { p._saiu = cb; },
      write(d) { p.escrito += d; },
      resize(c, r) { p.cols = c; p.rows = r; },
      kill() { p.vivo = false; if (p._saiu) p._saiu({ exitCode: 0 }); },
      // o que o processo "fala"
      fale(t) { if (p._dados) p._dados(t); },
    };
    abertos.push(p);
    return p;
  },
};

const servidor = Servidor.criarServidor(ptyFalso, CHAVE);
let base = '';

function url(caminho, extra = '') {
  return `${base}${caminho}?k=${CHAVE}${extra}`;
}

function abrir(id, o = {}) {
  return fetch(url('/abrir/' + id), {
    method: 'POST',
    body: JSON.stringify({ shell: 'powershell.exe', args: [], cwd: 'C:\\', cols: 80, rows: 24, ...o }),
  }).then(r => r.json());
}

// Le os blocos do fluxo um a um, como a extensao faz.
async function fluxo(id) {
  const r = await fetch(url('/fluxo/' + id));
  const leitor = r.body.getReader();
  const dec = new TextDecoder();
  return {
    async proximo() {
      const { value } = await leitor.read();
      return dec.decode(value);
    },
    fechar: () => leitor.cancel(),
  };
}

test('o servidor sobe e aceita so a chave certa', async () => {
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + servidor.address().port;
  assert.strictEqual((await fetch(base + '/saude')).status, 403);
  assert.strictEqual((await fetch(base + '/saude?k=outra')).status, 403);
  assert.ok((await (await fetch(url('/saude'))).json()).ok);
});

test('abrir uma vez cria o processo; abrir de novo anexa no mesmo', async () => {
  assert.deepStrictEqual(await abrir('s1'), { anexou: false });
  assert.strictEqual(abertos.length, 1);
  assert.deepStrictEqual(await abrir('s1'), { anexou: true });
  assert.strictEqual(abertos.length, 1, 'nao pode nascer um segundo processo');
});

test('o tamanho pedido na hora de anexar chega no processo', async () => {
  await abrir('s1', { cols: 100, rows: 40 });
  assert.strictEqual(abertos[0].cols, 100);
  assert.strictEqual(abertos[0].rows, 40);
});

test('o reload: fechar o fluxo e voltar devolve a tela inteira', async () => {
  const antes = await fluxo('s1');
  assert.ok((await antes.proximo()).includes('event: inicio'));

  abertos[0].fale('linha de antes\r\n');
  assert.ok((await antes.proximo()).includes('linha de antes'));

  await antes.fechar();              // aqui a janela do VS Code recarrega
  abertos[0].fale('falou com ninguem ouvindo\r\n');
  assert.deepStrictEqual(await abrir('s1'), { anexou: true }, 'a sessao tem que ter sobrevivido');

  const depois = await fluxo('s1');
  const volta = await depois.proximo();
  assert.ok(volta.includes('event: inicio'));
  assert.ok(volta.includes('linha de antes'), 'perdeu o que estava na tela');
  assert.ok(volta.includes('falou com ninguem ouvindo'), 'perdeu o que saiu durante o reload');
  await depois.fechar();
});

test('o que voce digita chega no processo', async () => {
  await fetch(url('/entrada/s1'), { method: 'POST', body: 'dir\r' });
  assert.ok(abertos[0].escrito.endsWith('dir\r'));
});

test('matar encerra de verdade e some da lista', async () => {
  assert.deepStrictEqual(await (await fetch(url('/matar/s1'), { method: 'POST' })).json(), { matou: true });
  assert.strictEqual(abertos[0].vivo, false);
  const saude = await (await fetch(url('/saude'))).json();
  assert.deepStrictEqual(saude.sessoes, []);
});

test('teto do servidor recusa sessao nova, mas anexar a viva sempre passa', async () => {
  assert.deepStrictEqual(await abrir('t1', { teto: 2 }), { anexou: false });
  assert.deepStrictEqual(await abrir('t2', { teto: 2 }), { anexou: false });
  const r = await abrir('t3', { teto: 2 });
  assert.strictEqual(r.segurada, true);
  assert.deepStrictEqual(await abrir('t1', { teto: 2 }), { anexou: true });
  await fetch(url('/matar/t1'), { method: 'POST' });
  await fetch(url('/matar/t2'), { method: 'POST' });
});

test('sessao parada dorme; a que fala ou recebe tecla fica', async () => {
  const MIN = 60000;
  await abrir('d1', { dormir: 30 * MIN });   // parada
  await abrir('d2', { dormir: 30 * MIN });   // falando
  await abrir('d3', { dormir: 30 * MIN });   // recebendo tecla
  await abrir('d4', {});                     // dormir desligado
  const [p1, p2, , p4] = abertos.slice(-4);
  const ouvido = await fluxo('d1');
  await ouvido.proximo();                    // inicio

  const daqui = Date.now() + 31 * MIN;
  for (const id of ['d2', 'd3']) Servidor.sessoes.get(id).ultimo = daqui - MIN;   // ativas ha 1 min
  Servidor.adormecerParadas(daqui);

  assert.ok((await ouvido.proximo()).includes('event: dormiu'), 'a tela tem que saber que dormiu');
  assert.strictEqual(p1.vivo, false);
  assert.strictEqual(p2.vivo, true);
  assert.strictEqual(p4.vivo, true);
  const saude = await (await fetch(url('/saude'))).json();
  assert.deepStrictEqual(saude.sessoes.sort(), ['d2', 'd3', 'd4']);
  await ouvido.fechar();

  // tecla e saida de verdade renovam o relogio
  p2.fale('x');
  await fetch(url('/entrada/d3'), { method: 'POST', body: 'a' });
  assert.ok(Date.now() - Servidor.sessoes.get('d2').ultimo < 1000);
  assert.ok(Date.now() - Servidor.sessoes.get('d3').ultimo < 1000);
});

test('teto cheio: a lista traz quando cada uma mexeu; a escolhida dorme e avisa a tela', async () => {
  for (const id of ['d2', 'd3', 'd4']) await fetch(url('/matar/' + id), { method: 'POST' });
  await abrir('v1', { rotulo: '#1 xcloud' });
  await abrir('v2', {});
  const p1 = abertos[abertos.length - 2];
  const saude = await (await fetch(url('/saude'))).json();
  assert.deepStrictEqual(saude.lista.map(s => [s.id, s.rotulo]), [['v1', '#1 xcloud'], ['v2', '']]);
  assert.ok(saude.lista.every(s => Date.now() - s.ultimo < 5000));

  const ouvido = await fluxo('v1');
  await ouvido.proximo();                    // inicio
  assert.deepStrictEqual(await (await fetch(url('/adormecer/v1'), { method: 'POST' })).json(), { dormiu: true });
  assert.ok((await ouvido.proximo()).includes('event: dormiu'), 'dormiu, nao caiu: senao a aba sobe sozinha');
  assert.strictEqual(p1.vivo, false);
  assert.deepStrictEqual((await (await fetch(url('/saude'))).json()).sessoes, ['v2']);
  await ouvido.fechar();
  await fetch(url('/matar/v2'), { method: 'POST' });
});

after(() => servidor.close());
