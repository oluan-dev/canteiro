// Canteiro no Linux: shell, Python das janelas e imagem colada.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pythonDoDitado, pythonDoSistema, shellDaSessao, argsDoShell } = require('../lib');

const ler = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('shell: o de login, bash na falta dele, nunca o powershell.exe salvo', () => {
  assert.equal(shellDaSessao('', 'linux', { SHELL: '/usr/bin/fish' }), '/usr/bin/fish');
  assert.equal(shellDaSessao('powershell.exe', 'linux', {}), '/bin/bash');
  assert.deepEqual(argsDoShell('claude', '/bin/bash', 'linux'), ['-l', '-i', '-c', "claude; exec '/bin/bash' -l -i"]);
});

test('ditado usa o venv proprio; a janela, o Python da distribuicao', () => {
  assert.equal(pythonDoDitado('', 'linux', '/home/l'), '/home/l/.canteiro-ditado/bin/python');
  assert.equal(pythonDoSistema(() => true), '/usr/bin/python3');
  assert.equal(pythonDoSistema(() => false), 'python3');
});

test('a janela do Linux vai no pacote e mede a mesma barra da pagina', () => {
  const py = ler('pip', 'linux', 'pip.py');
  assert.match(ler('media', 'pip.html'), /height: 30px/);
  assert.match(py, /BARRA, BOTOES, ALCA = 30, 126, 18/);
});

test('imagem colada no Linux vai como arquivo, sem depender de xclip', () => {
  assert.match(ler('media', 'canteiro.js'), /NO_LINUX \? itens\.filter\(i => i\.kind === 'file'\)/);
});
