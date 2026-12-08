const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Contexto, tipoDe, raizesUnicas, escritosNaConversa } = require('../contexto.js');

const espera = ms => new Promise(r => setTimeout(r, ms));
const casa = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-')));
function por(p, t) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); }

test('separa o que muda a IA do que e nota', () => {
  const t = (p, r) => assert.strictEqual(tipoDe(p), r, p);
  t('/a/CLAUDE.md', 'regra'); t('/a/AGENTS.md', 'regra'); t('/a/.claude/settings.json', 'regra');
  t('/h/.claude/projects/x/memory/a.md', 'regra'); t('/h/.claude/projects/x/123.jsonl', null);
  t('/h/.claude/projects/x/sessao/b.md', null); t('/h/.claude/commands/x.md', 'regra');
  t('/h/.claude/plugins/x/CLAUDE.md', null); t('/h/.claude/skills/z/SKILL.md', 'skill');
  t('/a/mem/x.md', 'regra'); t('/a/docs/x.md', 'nota'); t('/a/node_modules/x/README.md', null); t('/a/x.js', null);
});

test('nao vigia a mesma pasta duas vezes nem a casa inteira', () => {
  assert.deepStrictEqual(raizesUnicas(['/h/IA', '/h/IA/b', '/h', '/h/.claude', '/h/IA'], '/h'), ['/h/IA', '/h/.claude']);
});

test('acompanha novo, editado, apagado e o que mudou com o VS Code fechado', async () => {
  const raiz = casa(); const copias = casa();
  const regra = path.join(raiz, 'proj', 'CLAUDE.md'); const nota = path.join(raiz, 'docs', 'a.md');
  por(regra, 'um'); por(nota, 'x');
  let salvo = null;
  const abrir = async () => {
    const c = new Contexto({ raizes: [raiz], cofres: [path.join(raiz, 'docs')], casa: '/h', dirCopias: copias, estado: salvo, mudou: e => { salvo = JSON.parse(JSON.stringify(e)); } });
    await c.iniciar();
    return c;
  };
  let c = await abrir();
  assert.deepStrictEqual(c.lista().regras.map(x => [x.nome, x.novo]), [['CLAUDE.md', false]]);
  assert.strictEqual(c.lista().notas.length, 0, 'primeira vez nao acusa o que ja existia');
  await espera(300);

  por(regra, 'dois'); por(path.join(raiz, 'docs', 'nova.md'), 'n'); por(nota, 'xx');
  await espera(1800);
  let l = c.lista();
  assert.deepStrictEqual([l.regras[0].acao, l.regras[0].novo, l.regras[0].mudou], ['editado', true, true]);
  assert.strictEqual(fs.readFileSync(c.copia(regra, 'base'), 'utf8'), 'um');
  assert.deepStrictEqual(l.notas.map(x => x.nome + ':' + x.acao).sort(), ['a:editado', 'nova:novo']);
  assert.ok(l.notas.every(x => x.obsidian));

  por(regra, 'tres');   // sem ter olhado: a base continua a primeira
  await espera(1500);
  assert.strictEqual(fs.readFileSync(c.copia(regra, 'base'), 'utf8'), 'um');
  c.visto(regra);
  por(regra, 'quatro');
  await espera(1500);
  assert.strictEqual(fs.readFileSync(c.copia(regra, 'base'), 'utf8'), 'tres');
  c.visto();
  assert.ok(![...c.lista().regras, ...c.lista().notas].some(x => x.novo));
  c.parar();

  await espera(50);
  por(regra, 'cinco'); por(path.join(raiz, 'docs', 'fora.md'), 'f');
  c = await abrir();
  l = c.lista();
  assert.strictEqual(l.regras[0].novo, true);
  assert.deepStrictEqual(l.notas.filter(x => x.novo).map(x => x.nome), ['fora']);
  c.parar();
  fs.unlinkSync(regra);
  c = await abrir();
  assert.strictEqual(c.lista().regras[0].acao, 'apagado');
  c.parar();
});

test('o passeio chega na memoria da IA', async () => {
  const h = casa();
  por(path.join(h, '.claude', 'projects', 'p', 'memory', 'MEMORY.md'), 'x');
  por(path.join(h, '.claude', 'projects', 'p', 'sessao', 'y.md'), 'x');
  const c = new Contexto({ raizes: [path.join(h, '.claude')], casa: h, dirCopias: casa(), estado: null, mudou() {} });
  await c.iniciar();
  c.parar();
  assert.deepStrictEqual(c.lista().regras.map(x => [x.nome, x.onde]), [['MEMORY', 'memória da IA']]);
});

test('um monte de notas geradas vira uma linha so', async () => {
  const raiz = casa();
  const c = new Contexto({ raizes: [raiz], casa: '/h', dirCopias: casa(), estado: null, mudou() {} });
  await c.iniciar();
  await espera(300);
  for (let i = 0; i < 100; i += 1) por(path.join(raiz, 'n' + i + '.md'), 'x');
  await espera(2000);
  const l = c.lista().notas;
  c.parar();
  assert.strictEqual(l.length, 1, JSON.stringify(l.slice(0, 3)));
  assert.ok(l[0].lote && /notas de uma vez/.test(l[0].nome));
});

test('cada pasta aberta mostra so o que e dela', async () => {
  const h = casa(); const ia = path.join(h, 'IA'); const j = (...x) => path.join(h, ...x);
  const slug = ia.replace(/[^a-z0-9]/gi, '-');
  por(j('IA', 'AGENTS.md'), 'x'); por(j('IA', 'proj', 'CLAUDE.md'), 'x'); por(j('IA', 'proj', 'sub', 'AGENTS.md'), 'x');
  por(j('.claude', 'CLAUDE.md'), 'x'); por(j('.claude', 'projects', slug, 'memory', 'M.md'), 'x'); por(j('.claude', 'projects', 'outra', 'memory', 'N.md'), 'x');
  let salvo = null;
  const novo = raizes => new Contexto({ raizes, casa: h, dirCopias: path.join(h, 'copias'), estado: salvo, mudou: e => { salvo = JSON.parse(JSON.stringify(e)); } });
  const c = novo([ia, j('.claude')]);
  await c.iniciar();
  const ver = p => c.lista(p).regras.map(x => path.relative(h, x.caminho).split(path.sep).join('/')).sort();
  assert.deepStrictEqual(ver(ia), ['.claude/CLAUDE.md', '.claude/projects/' + slug + '/memory/M.md', 'IA/AGENTS.md'].sort());
  assert.deepStrictEqual(ver(j('IA', 'proj')), ['.claude/CLAUDE.md', 'IA/AGENTS.md', 'IA/proj/CLAUDE.md', 'IA/proj/sub/AGENTS.md'].sort());
  // editado por uma conversa da pasta IA: entra nela, mesmo sendo de outro projeto
  c.anotarTrabalho(ia, [j('IA', 'proj', 'CLAUDE.md'), j('IA', 'x.js')]);
  assert.ok(ver(ia).includes('IA/proj/CLAUDE.md'));
  c.parar();
  // pasta aberta depois: o que ja havia nela nao vira novidade
  por(j('nova', 'CLAUDE.md'), 'x'); por(j('nova', 'a.md'), 'x');
  const d = novo([ia, j('.claude'), j('nova')]);
  await d.iniciar();
  const l = d.lista(j('nova'));
  d.parar();
  assert.ok(l.regras.some(x => x.nome === 'CLAUDE.md' && !x.novo) && !l.notas.length, JSON.stringify(l));
});

test('acha na conversa os arquivos que ela escreveu', () => {
  const l = (name, file_path) => JSON.stringify({ message: { content: [{ type: 'tool_use', name, input: { file_path } }] } });
  assert.deepStrictEqual(escritosNaConversa(['cortada"tool_use" file_path', l('Edit', '/a/b.md'), l('Read', '/a/c.md'), l('Write', '/a/d.md')].join('\n')).map(p => p.split(path.sep).join('/')), ['/a/b.md', '/a/d.md']);
});
