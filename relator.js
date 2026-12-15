// Ponte entre cada sessao do claude e o Canteiro. O claude chama este script:
//   node relator.js status        -> como status line: stdin diz o modelo e o
//                                    esforco que estao rodando de verdade
//   node relator.js evento <tipo> -> como hook (Stop, Notification): a sessao
//                                    terminou de responder ou espera voce
// Tudo vira arquivo em CANTEIRO_ESTADO, que a extensao vigia.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const [modo, tipo] = process.argv.slice(2);
const id = process.env.CANTEIRO_SESSAO;
const dir = process.env.CANTEIRO_ESTADO;

let entrada = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { entrada += d; });
process.stdin.on('end', () => {
  if (modo === 'status') {
    // O refresh roda a cada 15 s: so grava (e acorda a extensao) se mudou.
    const st = lerStatus(entrada);
    if (st && !igualAoGravado(st)) gravar(id + '.status.json', st);
    repassarStatus(entrada);
  } else if (modo === 'evento') {
    gravar(id + '.evento.json', lerEvento(tipo, entrada));
  }
});

function lerStatus(texto) {
  try {
    const d = JSON.parse(texto);
    return {
      modelo: (d.model && d.model.id) || '',
      nomeModelo: (d.model && d.model.display_name) || '',
      esforco: (d.effort && d.effort.level) || '',
      quando: Date.now(),
    };
  } catch (_) { return null; }
}

// O hook diz qual conversa o claude esta usando de verdade (session_id) e
// onde ela mora (transcript_path). E isso que deixa o painel voltar para ela
// depois, sem o Canteiro ter de adivinhar nada.
function lerEvento(qual, texto) {
  let d = {};
  try { d = JSON.parse(texto) || {}; } catch (_) { /* hook sem corpo */ }
  // 'inicio' so registra a conversa: nao e resposta nem pedido de atencao.
  const tipo = qual === 'notification' ? 'atencao' : (qual === 'inicio' ? 'inicio' : 'respondeu');
  return {
    tipo,
    mensagem: d.message || '',
    conversa: d.session_id || '',
    transcrito: d.transcript_path || '',
    // SessionStart diz de onde veio: 'clear' e conversa nova no mesmo painel
    origem: d.source || '',
    quando: Date.now(),
  };
}

function igualAoGravado(st) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, id + '.status.json'), 'utf8'));
    return v.modelo === st.modelo && v.nomeModelo === st.nomeModelo && v.esforco === st.esforco;
  } catch (_) { return false; }
}

function gravar(nome, dados) {
  if (!dados || !id || !dir || !/^[a-z0-9]+$/i.test(id)) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const destino = path.join(dir, nome);
    fs.writeFileSync(destino + '.tmp', JSON.stringify(dados));
    fs.renameSync(destino + '.tmp', destino);
  } catch (_) { /* sem gravar, o resto segue */ }
}

// A status line que o usuario ja tinha continua aparecendo: recebe o mesmo stdin.
function repassarStatus(texto) {
  const original = process.env.CANTEIRO_STATUSLINE_ORIGINAL;
  if (!original) return;
  const filho = spawn(original, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] });
  filho.on('error', () => {});
  filho.stdin.end(texto);
}
