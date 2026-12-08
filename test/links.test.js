// Gerado a mao: guarda a deteccao de caminho clicavel do media/canteiro.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Pega as tres pecas direto do arquivo do webview, para o teste quebrar se elas mudarem.
const fonte = fs.readFileSync(path.join(__dirname, '..', 'media', 'canteiro.js'), 'utf8');
const pedaco = fonte.slice(fonte.indexOf('const EXT ='), fonte.indexOf('function nomeDe'));
const { RE_CAMINHO, pareceCaminho, juntarLinhas } =
  new Function(pedaco + ' return { RE_CAMINHO, pareceCaminho, juntarLinhas };')();

function achar(texto) {
  RE_CAMINHO.lastIndex = 0;
  const achados = [];
  for (const m of texto.matchAll(RE_CAMINHO)) {
    const cam = m[0].replace(/[.,;:]+$/, '');
    if (pareceCaminho(cam)) achados.push(cam);
  }
  return achados;
}

test('nome de arquivo com espaco vira um link so, sem engolir o vizinho', () => {
  const m = 'C:\\Users\\dev\\IA\\Documentos Empresas\\Manuais\\';
  assert.deepStrictEqual(achar(m + 'Manual Planos 2026.pdf'), [m + 'Manual Planos 2026.pdf']);
  assert.deepStrictEqual(achar('ficou em ' + m + 'rascunho\\Manual Planos 2026.docx.'), [m + 'rascunho\\Manual Planos 2026.docx']);
  assert.deepStrictEqual(achar('C:\\x\\a.md e C:\\x\\b.md agora'), ['C:\\x\\a.md', 'C:\\x\\b.md']);
  assert.deepStrictEqual(achar('C:\\x\\pasta com nome\\'), ['C:\\x\\pasta com nome\\']);
});

test('caminho na tela vira link', () => {
  assert.deepStrictEqual(achar('veja projetos/base-conhecimento/2026-10-27-desenho.md ai'), ['projetos/base-conhecimento/2026-10-27-desenho.md']);
  assert.deepStrictEqual(achar('veja questions.md ai'), ['questions.md']);
  assert.deepStrictEqual(achar('veja media\\canteiro.js:136 ai'), ['media\\canteiro.js:136']);
  assert.deepStrictEqual(achar('veja C:\\Users\\dev\\IA\\extension.js ai'), ['C:\\Users\\dev\\IA\\extension.js']);
  assert.deepStrictEqual(achar('veja src/ ai'), ['src/']);
});

test('palavra comum e versao nao viram link', () => {
  for (const t of ['leia o arquivo agora', 'v0.24.0 instalada', 'etc. e tal', '3 nao funcionou']) {
    assert.deepStrictEqual(achar(t), [], t);
  }
});

test('pasta com espaco e acento entra no caminho absoluto', () => {
  assert.deepStrictEqual(achar('1. Desenhei. C:\\Users\\dev\\IA\\Marketing Empresas\\projetos\\c1_quadro_s5.png.'),
    ['C:\\Users\\dev\\IA\\Marketing Empresas\\projetos\\c1_quadro_s5.png']);
  assert.deepStrictEqual(achar('em C:\\IA\\Negócio próprio\\notas.md ok'), ['C:\\IA\\Negócio próprio\\notas.md']);
  assert.deepStrictEqual(achar('veja a.md e b.md'), ['a.md', 'b.md']);
});

// Linha como o provideLinks le: texto, coluna de cada caractere, y.
const linha = (texto, y, envolta = false) => ({ texto, xs: [...texto].map((_, i) => i), y, envolta });

test('link quebrado em duas linhas volta inteiro', () => {
  // claude quebrou o caminho no espaco da pasta e recuou a linha seguinte
  let j = juntarLinhas([linha('   C:\\IA\\Marketing          ', 1), linha('   Empresas\\cena.png', 2)], 30);
  assert.deepStrictEqual(achar(j.texto), ['C:\\IA\\Marketing Empresas\\cena.png']);
  assert.deepStrictEqual(j.pos[j.texto.indexOf('cena')], { x: 13, y: 2 });
  // URL comprida cortada na borda: cola sem espaco
  j = juntarLinhas([linha('https://cmem.ai/pro?fr', 1), linha('   om=session-start', 2)], 22);
  assert.strictEqual(j.texto, 'https://cmem.ai/pro?from=session-start');
  // quebra do proprio terminal: nao tira recuo nem poe espaco
  j = juntarLinhas([linha('abc/de', 1), linha('f.md', 2, true)], 6);
  assert.strictEqual(j.texto, 'abc/def.md');
});

const BARRA = String.fromCharCode(92);
// Caminho com barra invertida sem precisar escapar no teste.
const W = t => t.split('|').join(BARRA);
test('pasta sem extensao, com espaco e quebrada na linha, vira link', () => {
  const j = juntarLinhas([
    linha(W('Arquivos em C:|Users|dev|IA|Negocio'), 1),
    linha(W('proprio|clientes|cliente-a|final|:'), 2),
  ], 60);
  assert.deepStrictEqual(achar(j.texto), [W('C:|Users|dev|IA|Negocio proprio|clientes|cliente-a|final|')]);
});

test('URL que o claude quebrou antes da borda volta inteira', () => {
  // bytes reais: linha de 58 colunas num terminal de 61, resto recuado embaixo
  const j = juntarLinhas([
    linha('     (https://www.exemplo.com.br/rj/rio-de-janeiro/centro/0000', 1),
    linha('     1203-rua-senador-dantas/)), entao nao chutei.', 2),
  ], 61);
  assert.ok(j.texto.includes('https://www.exemplo.com.br/rj/rio-de-janeiro/centro/00001203-rua-senador-dantas/'), j.texto);
  // URL curta no fim de linha curta nao gruda na palavra de baixo
  const k = juntarLinhas([linha('veja https://x.com', 1), linha('  e depois', 2)], 61);
  assert.strictEqual(k.texto, 'veja https://x.com e depois');
});
