// Partes do host sem dependencia do VS Code, para os testes rodarem no node.

// Os modelos do menu, com a versao no nome. IDs conferidos no binario do
// claude em 2026-10-19; versao aposentada aparece como erro no proprio terminal.
const LISTA_MODELOS = [
  { familia: 'Fable', id: 'claude-fable-5-1', rotulo: 'Fable 5.1' },
  { familia: 'Fable', id: 'claude-fable-5', rotulo: 'Fable 5' },
  { familia: 'Opus', id: 'claude-opus-5-5', rotulo: 'Opus 5.5' },
  { familia: 'Opus', id: 'claude-opus-5', rotulo: 'Opus 5' },
  { familia: 'Opus', id: 'claude-opus-4-8', rotulo: 'Opus 4.8' },
  { familia: 'Sonnet', id: 'claude-sonnet-5-5', rotulo: 'Sonnet 5.5' },
  { familia: 'Sonnet', id: 'claude-sonnet-5', rotulo: 'Sonnet 5' },
  { familia: 'Sonnet', id: 'claude-sonnet-4-6', rotulo: 'Sonnet 4.6' },
  { familia: 'Haiku', id: 'claude-haiku-5-5', rotulo: 'Haiku 5.5' },
  { familia: 'Haiku', id: 'claude-haiku-4-5', rotulo: 'Haiku 4.5' },
];

// So valores conhecidos viram flag: o texto vai parar numa linha de comando.
// Os apelidos curtos ficam aceitos para estado salvo pela v0.2.
const MODELOS = new Set([...LISTA_MODELOS.map(m => m.id), 'fable', 'opus', 'sonnet', 'haiku']);
const ESFORCOS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

// arquivoSettings entre aspas simples: e a forma literal do PowerShell. Um
// caminho com aspas simples ficaria ambiguo, entao fica de fora.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Sessao nova abre sem id nenhum: quem escolhe o id e o claude, e ele nos
// conta pelo hook. Forcar o id com --session-id dava "already in use" quando
// a conversa ja existia; so retomamos id que veio dele.
function linhaDeComando(comando, modelo, esforco, arquivoSettings, sessaoId, retomar) {
  if (!comando) return '';
  const partes = [comando];
  if (retomar && UUID.test(sessaoId || '')) partes.push('--resume', sessaoId);
  if (MODELOS.has(modelo)) partes.push('--model', modelo);
  if (ESFORCOS.has(esforco)) partes.push('--effort', esforco);
  if (arquivoSettings && !arquivoSettings.includes("'")) partes.push('--settings', `'${arquivoSettings}'`);
  return partes.join(' ');
}

// Settings extras de cada sessao: a status line e os hooks passam pelo
// relator. Barras normais no caminho funcionam no cmd e no bash.
function settingsDoRelator(caminhoRelator) {
  const base = 'node "' + caminhoRelator.replace(/\\/g, '/') + '"';
  const gancho = tipo => [{ hooks: [{ type: 'command', command: base + ' evento ' + tipo }] }];
  return {
    statusLine: { type: 'command', command: base + ' status' },
    hooks: {
      // SessionStart avisa na abertura qual conversa o claude criou: sem ele,
      // o painel so se registra depois da primeira troca de mensagens.
      SessionStart: gancho('inicio'),
      Stop: gancho('stop'),
      Notification: gancho('notification'),
    },
  };
}

// locks: [{ porta, pid, pastas: [string], quando }]. Escolhe o mais recente
// que cobre alguma pasta desta janela e cujo processo ainda vive.
function escolherPorta(locks, nossasPastas, vivo) {
  const nossas = nossasPastas.map(p => p.toLowerCase());
  let melhor = null;
  for (const l of locks) {
    const pastas = (l.pastas || []).map(p => String(p).toLowerCase());
    if (!nossas.some(n => pastas.includes(n))) continue;
    if (!vivo(l.pid)) continue;
    if (!melhor || l.quando > melhor.quando) melhor = l;
  }
  return melhor ? melhor.porta : null;
}

// Caminhos para colar no prompt do claude: aspas quando tem espaco, um espaco
// no fim para o proximo texto nao grudar.
function caminhosParaColar(caminhos) {
  // caractere de controle (ESC, CR, LF) num nome de arquivo sairia do modo colar do terminal
  const limpos = caminhos.filter(c => c && !/[\x00-\x1f\x7f]/.test(c)).map(c => (/\s/.test(c) ? `"${c}"` : c));
  return limpos.length ? limpos.join(' ') + ' ' : '';
}

// Nome vindo do webview vira so um nome de arquivo, sem pasta nem caractere
// que o Windows recusa.
function nomeSeguro(nome) {
  const base = String(nome || '').split(/[\\/]/).pop();
  const limpo = base.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 120);
  return limpo || 'arquivo';
}

function semEnfeite(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

// Para qual sessao viva vai o recado. O alvo pode ser o id do painel, o id da
// conversa (inteiro ou o comeco dele) ou um pedaco do nome/pasta do jeito que
// ele fala: "caixa", "financeiro", "a que me constroi".
//
// Casou com duas, devolve { ambiguo: [...] } em vez de escolher. Mandar o
// prompt para a sessao errada e pior do que nao mandar.
function acharPorAlvo(vivas, alvo) {
  const cru = String(alvo || '').trim();
  const k = semEnfeite(cru);
  if (!cru) return null;
  const exato = vivas.find(s => s.id === cru || s.conversa === cru
    || (cru.length >= 6 && String(s.conversa || '').startsWith(cru)));
  if (exato) return exato;
  if (!k) return null;
  const casa = vivas.filter(s => semEnfeite(s.nome).includes(k) || semEnfeite(s.pasta).includes(k));
  if (casa.length === 1) return casa[0];
  return casa.length ? { ambiguo: casa } : null;
}

// Estado salvo -> lista de canteiros [{ id, nome, guias, guiaAtiva }].
// Aceita as tres formas que ja existiram: lista de guias (v1), categorias
// dentro de um canteiro so (v2) e a atual (v3). Guia sem dono cai no primeiro.
function migrarEstado(salvo, novoId) {
  const obj = salvo && !Array.isArray(salvo) && typeof salvo === 'object' ? salvo : null;

  if (obj && Array.isArray(obj.canteiros)) {
    const bons = obj.canteiros.filter(c => c && typeof c.id === 'string' && typeof c.nome === 'string');
    return bons.map(c => ({
      id: c.id,
      nome: c.nome,
      guias: Array.isArray(c.guias) ? c.guias : [],
      guiaAtiva: typeof c.guiaAtiva === 'string' ? c.guiaAtiva : null,
      aberto: c.aberto !== false, // estado antigo nao tinha o campo: conta como aberto
    }));
  }

  const guias = Array.isArray(salvo) ? salvo : (obj && Array.isArray(obj.guias) ? obj.guias : []);
  if (!guias.length && !(obj && Array.isArray(obj.categorias) && obj.categorias.length)) return [];

  const categorias = obj && Array.isArray(obj.categorias) ? obj.categorias.filter(c => c && c.id) : [];
  if (!categorias.length) {
    return [{ id: novoId(), nome: 'Canteiro', guias, guiaAtiva: guias[0] ? guias[0].id : null, aberto: true }];
  }
  const canteiros = categorias.map(c => {
    const minhas = guias.filter(g => g && g.categoria === c.id);
    return {
      id: novoId(),
      nome: c.nome || 'Canteiro',
      guias: minhas,
      guiaAtiva: minhas.some(g => g.id === c.ultimaGuia) ? c.ultimaGuia : (minhas[0] ? minhas[0].id : null),
      aberto: true,
    };
  });
  // Guia cuja categoria sumiu nao pode se perder: vai para o primeiro canteiro.
  const donas = new Set(categorias.map(c => c.id));
  const orfas = guias.filter(g => g && !donas.has(g.categoria));
  if (orfas.length) {
    canteiros[0].guias = canteiros[0].guias.concat(orfas);
    if (!canteiros[0].guiaAtiva) canteiros[0].guiaAtiva = orfas[0].id;
  }
  return canteiros;
}

// O estado mora em dois lugares: o armazenamento do VS Code e um arquivo de
// backup. Vale o mais recente que tenha canteiros; sem data, o do VS Code.
function salvoMaisNovo(doEstado, doArquivo) {
  const tem = s => !!(s && Array.isArray(s.canteiros) ? s.canteiros.length : (Array.isArray(s) && s.length));
  if (!tem(doArquivo)) return doEstado;
  if (!tem(doEstado)) return doArquivo;
  const quando = s => (s && typeof s.quando === 'number' ? s.quando : 0);
  return quando(doArquivo) > quando(doEstado) ? doArquivo : doEstado;
}

// O claude recusa retomar quando a conversa sumiu do disco. Adivinhar isso
// pelo formato dos arquivos ja falhou duas vezes; aqui lemos a resposta dele.
function recusouRetomar(texto) {
  return /No conversation found with session ID/i.test(String(texto || ''));
}

// O claude tambem recusa --resume quando aquela conversa ainda esta rodando
// em segundo plano: manda abrir com `claude attach <id>`. Texto medido na tela
// em 20/10. Devolve o id curto, ou '' quando nao e esse caso.
function rodandoAoFundo(texto) {
  const m = /running in the background \(([0-9a-f]{6,})\)/i.exec(String(texto || ''));
  return m ? m[1] : '';
}

// Quais canteiros a extensao deve reabrir sozinha. Fica de fora o que ja tem
// aba: ou montada (idsMontados) ou ainda adormecida, que o VS Code so acorda
// quando voce clica (rotulosDeAbas). Sem isso, cada reload criava uma aba a
// mais para o mesmo canteiro.
function canteirosParaReabrir(canteiros, idsMontados, rotulosDeAbas) {
  const montados = new Set(idsMontados || []);
  const comAba = new Set(rotulosDeAbas || []);
  return (canteiros || []).filter(c => c && c.aberto && !montados.has(c.id) && !comAba.has(c.nome));
}

// "Canteiro", depois "Canteiro 2", "Canteiro 3"… sem repetir nome existente.
function nomeLivre(nomes, base = 'Canteiro') {
  const usados = new Set(nomes);
  if (!usados.has(base)) return base;
  let n = 2;
  while (usados.has(base + ' ' + n)) n += 1;
  return base + ' ' + n;
}

module.exports = {
  LISTA_MODELOS, linhaDeComando, settingsDoRelator, escolherPorta,
  caminhosParaColar, nomeSeguro, migrarEstado, nomeLivre, salvoMaisNovo, UUID,
  semEnfeite, acharPorAlvo,
  recusouRetomar, rodandoAoFundo, canteirosParaReabrir,
};
