// Sessao mudando de uma janela do VS Code para outra.
//
// Cada janela e uma extensao separada, com os canteiros dela. O claude mora no
// servidor de sessoes, que e um so: o que muda de janela e o painel. As janelas
// trocam recado por arquivo na pasta de estado, `_muda-<pid de quem le>-*.json`:
//   pedir   a sessao caiu aqui (arrasto); quem for dono, manda
//   levar   a sessao vai junto, em copia; quem recebe guarda e confirma
//   chegou  guardada do outro lado: so agora quem mandou solta a dela
// Solta por ultimo: janela que some no meio do caminho nao leva a sessao junto.
const fs = require('fs');
const path = require('path');

const FRESCA = 15000;    // janela publica a cada 5 s; mais velha que isto, fechou
const VALIDADE = 30000;  // recado velho e de quando a janela estava suspensa

// ganchos: copia(id) -> { no, de } ou null; receber(recado) -> guardou?;
// soltar(id); avisar(texto)
function criar({ dir, pid, espera = 5000, copia, receber, soltar, avisar }) {
  let conta = 0;
  const esperando = new Map();   // sessaoId -> relogio de "ninguem respondeu"
  const meu = '_muda-' + pid + '-';

  const ler = nome => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, nome), 'utf8')); } catch (_) { return null; }
  };
  const listar = () => { try { return fs.readdirSync(dir); } catch (_) { return []; } };

  function mandar(para, recado) {
    const destino = path.join(dir, '_muda-' + para + '-' + pid + '-' + (conta += 1) + '.json');
    fs.writeFileSync(destino + '.tmp', JSON.stringify({ ...recado, remetente: pid, quando: Date.now() }));
    fs.renameSync(destino + '.tmp', destino);
  }

  // As outras janelas abertas que sabem receber sessao (publicam `canteiros`).
  function janelas() {
    return listar().filter(n => /^_vivas-\d+\.json$/.test(n)).map(ler)
      .filter(j => j && j.pid !== pid && Array.isArray(j.canteiros) && Date.now() - j.quando < FRESCA);
  }

  function aguardar(id) {
    clearTimeout(esperando.get(id));
    esperando.set(id, setTimeout(() => {
      esperando.delete(id);
      avisar('a outra janela não respondeu e a sessão ficou onde estava. Recarregue as duas janelas (Reload Window) e tente de novo.');
    }, espera));
  }
  function respondeu(id) {
    clearTimeout(esperando.get(id));
    esperando.delete(id);
  }

  function levar(id, para, canteiro, onde = null) {
    const sessao = copia(id);
    if (!sessao) return false;
    aguardar(id);
    mandar(para, { t: 'levar', id, sessao, canteiro, onde });
    return true;
  }

  function pedir(id, canteiro, onde) {
    aguardar(id);
    for (const j of janelas()) mandar(j.pid, { t: 'pedir', id, canteiro, onde });
  }

  function atender(nome) {
    if (!nome.startsWith(meu) || !nome.endsWith('.json')) return;
    const r = ler(nome);
    if (!r) return;
    try { fs.unlinkSync(path.join(dir, nome)); } catch (_) { return; /* ja atendido */ }
    if (r.t === 'chegou') {          // vale mesmo atrasado: ela ja mora la
      respondeu(r.id);
      soltar(r.id);
      return;
    }
    if (Date.now() - r.quando > VALIDADE) return;
    if (r.t === 'pedir') levar(r.id, r.remetente, r.canteiro, r.onde);
    else if (r.t === 'levar') {
      respondeu(r.id);
      if (receber(r)) mandar(r.remetente, { t: 'chegou', id: r.id });
    }
  }

  // O fs.watch as vezes perde aviso: de tempos em tempos olha a caixa. De
  // quebra, joga fora recado para janela que ja fechou.
  function varrer() {
    for (const nome of listar()) {
      if (!nome.startsWith('_muda-')) continue;
      if (nome.startsWith(meu)) { atender(nome); continue; }
      try {
        const arq = path.join(dir, nome);
        if (Date.now() - fs.statSync(arq).mtimeMs > 10 * 60000) fs.unlinkSync(arq);
      } catch (_) { /* outra janela levou */ }
    }
  }

  return { janelas, levar, pedir, atender, varrer };
}

module.exports = { criar };
