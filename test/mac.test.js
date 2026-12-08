// Canteiro no Mac: shell da sessao e caminho absoluto clicavel.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pythonDoDitado, shellDaSessao, argsDoShell } = require('../lib');

const fonte = fs.readFileSync(path.join(__dirname, '..', 'media', 'canteiro.js'), 'utf8');
const pedaco = fonte.slice(fonte.indexOf('const EXT ='), fonte.indexOf('function nomeDe'));
const { RE_CAMINHO, pareceCaminho } = new Function(pedaco + ' return { RE_CAMINHO, pareceCaminho };')();
const achar = t => [...t.matchAll(RE_CAMINHO)].map(m => m[0].replace(/[.,;:]+$/, '')).filter(pareceCaminho);

test('shell: zsh no Mac mesmo com powershell.exe salvo, PowerShell no Windows', () => {
  assert.equal(shellDaSessao('powershell.exe', 'darwin', { SHELL: '/bin/zsh' }), '/bin/zsh');
  assert.equal(shellDaSessao('', 'darwin', {}), '/bin/zsh');
  assert.equal(shellDaSessao('/bin/bash', 'darwin', {}), '/bin/bash');
  assert.equal(shellDaSessao('', 'win32', {}), 'powershell.exe');
});

test('shell fica aberto depois do claude sair', () => {
  assert.deepEqual(argsDoShell('claude', '/bin/zsh', 'darwin'), ['-l', '-i', '-c', "claude; exec '/bin/zsh' -l -i"]);
  assert.deepEqual(argsDoShell('', '/bin/zsh', 'darwin'), ['-l', '-i']);
  assert.deepEqual(argsDoShell('claude', 'powershell.exe', 'win32'), ['-NoLogo', '-NoExit', '-Command', 'claude']);
});

test('ditado: no Mac ignora o Python do Windows', () => {
  assert.equal(pythonDoDitado('C:\\x\\python.exe', 'darwin', '/Users/l'), '/Users/l/.canteiro-ditado/bin/python');
  assert.equal(pythonDoDitado('/opt/py', 'darwin', '/Users/l'), '/opt/py');
  assert.equal(pythonDoDitado('C:\\x\\python.exe', 'win32'), 'C:\\x\\python.exe');
});

test('caminho do Mac na tela vira link inteiro', () => {
  assert.deepEqual(achar('veja /Users/dev/IA/Negocio proprio/plano 60.md ai'), ['/Users/dev/IA/Negocio proprio/plano 60.md']);
  assert.deepEqual(achar('em /Users/dev/IA/a.js:12:3.'), ['/Users/dev/IA/a.js:12:3']);
  assert.deepEqual(achar('rode /resume agora'), []);
});
