// Mostra imagens na janelinha do Canteiro, por cima do terminal da sessao.
// Rodar de dentro de uma sessao do Canteiro: node "$CANTEIRO_VER" a.png b.jpg
// Grava <sessao>.imagem.json na pasta de estado; a extensao vigia e abre.
const fs = require('fs');
const path = require('path');

const { CANTEIRO_ESTADO: dir, CANTEIRO_SESSAO: id } = process.env;
if (!dir || !id) {
  console.error('fora do Canteiro: CANTEIRO_ESTADO e CANTEIRO_SESSAO vazios');
  process.exit(1);
}
// Git Bash escreve /c/Users/...; o node no Windows leria como C:\c\Users\...
const caminhos = process.argv.slice(2)
  .map(c => path.resolve(process.platform === 'win32' ? c.replace(/^\/([a-zA-Z])\//, '$1:/') : c));
if (!caminhos.length) {
  console.error('uso: node "$CANTEIRO_VER" imagem.png [outra.jpg ...]');
  process.exit(1);
}
const faltam = caminhos.filter(c => !fs.existsSync(c));
if (faltam.length) {
  console.error('nao achei: ' + faltam.join(', '));
  process.exit(1);
}
fs.writeFileSync(path.join(dir, id + '.imagem.json'), JSON.stringify({ caminhos, em: Date.now() }));
console.log('na tela do Canteiro: ' + caminhos.length + ' imagem(ns)');
