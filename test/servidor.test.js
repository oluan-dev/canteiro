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

after(() => servidor.close());
