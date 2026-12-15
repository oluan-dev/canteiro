// Partes do host sem dependencia do VS Code, para os testes rodarem no node.
const path = require('path');

// Os modelos do menu, com a versao no nome. IDs conferidos no binario do
// claude em 2026-10-19 (Fable 5.2: 2026-11-10, claude 2.1.322); versao
// aposentada aparece como erro no proprio terminal.
const LISTA_MODELOS = [
  { familia: 'Fable', id: 'claude-fable-5-2', rotulo: 'Fable 5.2' },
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

// Shell de cada sessao. Vazio = o do sistema: PowerShell no Windows, o shell
// de login no Mac (zsh) e no Linux (bash). 'powershell.exe' vindo de config antiga nao vale fora
// do Windows.
function shellDaSessao(pedido, plataforma = process.platform, env = process.env) {
  const s = String(pedido || '').trim();
  if (plataforma === 'win32') return s || 'powershell.exe';
  return s && !/\.exe$/i.test(s) ? s : (env.SHELL || (plataforma === 'linux' ? '/bin/bash' : '/bin/zsh'));
}

// Python das janelas no Linux: o da distribuicao, que e quem enxerga o GTK.
// O 'python3' do PATH pode ser de um pyenv ou venv, sem o gi.
function pythonDoSistema(existe = require('fs').existsSync) {
  return existe('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
}

// Python do ditado. O caminho do Windows (.exe) nao vale no Mac nem no Linux: la e o venv
// ~/.canteiro-ditado (ver ouvido_mac.py).
function pythonDoDitado(pedido, plataforma = process.platform, casa = require('os').homedir()) {
  const s = String(pedido || '').trim();
  if (plataforma === 'win32' || (s && !/\.exe$/i.test(s))) return s;
  return casa + '/.canteiro-ditado/bin/python';
}

// Roda a linha e deixa o shell aberto depois (-NoExit no PowerShell). No Mac o
// shell e de login e interativo: o VS Code aberto pelo Dock nao herda o PATH do
// ~/.zshrc, onde moram o claude e o node.
function argsDoShell(linha, shell, plataforma = process.platform) {
  if (plataforma === 'win32') return linha ? ['-NoLogo', '-NoExit', '-Command', linha] : ['-NoLogo'];
  return linha ? ['-l', '-i', '-c', linha + `; exec '${shell}' -l -i`] : ['-l', '-i'];
}

// Settings extras de cada sessao: a status line e os hooks passam pelo
// relator. Barras normais no caminho funcionam no cmd e no bash.
function settingsDoRelator(caminhoRelator) {
  const base = 'node "' + caminhoRelator.replace(/\\/g, '/') + '"';
  const gancho = tipo => [{ hooks: [{ type: 'command', command: base + ' evento ' + tipo }] }];
  return {
    // /model e /effort nao sao evento de conversa: sem o refresh, a status
    // line so roda de novo na proxima mensagem e o rodape fica no antigo.
    statusLine: { type: 'command', command: base + ' status', refreshInterval: 15 },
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
// ele fala: "maria", "financeiro", "a que me constroi".
//
// Casou com duas, devolve { ambiguo: [...] } em vez de escolher. Mandar o
// prompt para a sessao errada e pior do que nao mandar.
function acharPorAlvo(vivas, alvo) {
  const cru = String(alvo || '').trim();
  const k = semEnfeite(cru);
  if (!cru) return null;
  if (/^#?\d+$/.test(cru)) return vivas.find(s => s.num === Number(cru.replace('#', ''))) || null;
  const exato = vivas.find(s => s.id === cru || s.conversa === cru
    || (cru.length >= 6 && String(s.conversa || '').startsWith(cru)));
  if (exato) return exato;
  if (!k) return null;
  const casa = vivas.filter(s => semEnfeite(s.nome).includes(k) || semEnfeite(s.pasta).includes(k));
  if (casa.length === 1) return casa[0];
  return casa.length ? { ambiguo: casa } : null;
}

// Numero de cada sessao, unico entre todos os canteiros, para chamar por fala
// ("manda pra 3"). Quem ja tem numero no mapa mantem; nova pega o proximo.
// Numero nunca volta a ser usado, senao recado antigo cai na sessao errada.
// Devolve o proximo livre e se algum no mudou.
function numerar(canteiros, mapa, proximo) {
  const nos = [];
  const juntar = no => {
    if (!no) return;
    if (no.tipo === 'divisao') (no.filhos || []).forEach(juntar);
    else nos.push(no);
  };
  for (const c of canteiros) for (const g of c.guias || []) juntar(g.raiz);
  for (const no of nos) if (!mapa.has(no.id) && Number.isInteger(no.num)) mapa.set(no.id, no.num);
  for (const n of mapa.values()) proximo = Math.max(proximo, n + 1);
  let mudou = false;
  for (const no of nos) {
    if (!mapa.has(no.id)) mapa.set(no.id, proximo++);
    if (no.num !== mapa.get(no.id)) { no.num = mapa.get(no.id); mudou = true; }
  }
  return { proximo, mudou };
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
      listaAberta: c.listaAberta !== false, // grupo do canteiro na aba unica
      naLista: c.naLista === true,          // aparece na aba unica (so os que estavam abertos)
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
// do usuario em 20/10. Devolve o id curto, ou '' quando nao e esse caso.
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

// ---------- caminho clicado no terminal ----------

// O que o editor de texto do VS Code abre direito. O resto (docx, pdf, png,
// mp4...) vai para o programa padrao do Windows.
const TEXTO = new Set(('md markdown txt log json jsonl jsonc yml yaml toml ini cfg conf env csv tsv ' +
  'js cjs mjs jsx ts tsx py pyw pyi sh bash ps1 psm1 bat cmd go rs java kt rb php c h cpp hpp cs ' +
  'sql html htm css scss vue svelte xml svg base canvas lock gitignore').split(' '));

function ehTexto(cheio) {
  const ext = path.extname(cheio).slice(1).toLowerCase();
  return !ext || TEXTO.has(ext);
}

const PULAR = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next']);

// Procura `rel` (nome solto ou caminho relativo) dentro de `raiz`, pasta por
// pasta, mais raso primeiro. ponytail: para em 20 mil entradas; pasta enorme
// fica sem achar, e quem resolve e o Claude escrever o caminho inteiro.
function procurar(fs, raiz, rel) {
  const fila = [raiz];
  let vistos = 0;
  while (fila.length && vistos < 20000) {
    const dir = fila.shift();
    const alvo = path.join(dir, rel);
    if (dir !== raiz && fs.existsSync(alvo)) return alvo;
    let itens = [];
    try { itens = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const it of itens) {
      vistos += 1;
      if (it.isDirectory() && !PULAR.has(it.name)) fila.push(path.join(dir, it.name));
    }
  }
  return null;
}

// Do texto clicado ao arquivo de verdade. `perto` sao as pastas que aparecem
// na tela logo acima do clique ("Arquivos em C:\...\final\:" e depois so os
// nomes): vem antes da pasta da sessao. Devolve { cheio, linha, coluna } ou null.
function resolverCaminho(bruto, base, perto = [], fs = require('fs'), home = require('os').homedir()) {
  const texto = String(bruto || '').trim().replace(/^["']|["']$/g, '');
  if (!texto) return null;
  const m = texto.match(/^(.*?)(?::(\d+))?(?::(\d+))?$/);
  let alvo = m[1];
  const linha = Number(m[2] || 0);
  const coluna = Number(m[3] || 0);
  if (alvo.startsWith('~')) alvo = path.join(home, alvo.slice(1));
  const achou = cheio => ({ cheio: path.resolve(cheio), linha, coluna });

  if (path.isAbsolute(alvo)) return fs.existsSync(alvo) ? achou(alvo) : null;

  const pastas = [...perto, base].filter(Boolean);
  for (const p of pastas) {
    const c = path.resolve(p, alvo);
    if (fs.existsSync(c)) return achou(c);
  }
  for (const p of pastas) {
    const c = procurar(fs, p, alvo);
    if (c) return achou(c);
  }
  return null;
}

// Freio de sessoes novas. Cada sessao e um claude de ~300 MB; um erro de
// tela que mande abrir todas de uma vez travava a maquina (30/10: 16 juntas).
// `inicios` = quando as ultimas sessoes novas subiram (ms). Sessao que ja roda
// no servidor (reload) nao conta: so reanexa.
function podeSubir(inicios, agora, vivas, limites = {}) {
  const { rajada = 3, janela = 15000, teto = 20 } = limites;
  if (vivas >= teto) {
    return { ok: false, cheio: true, motivo: vivas + ' sessões já abertas (limite canteiro.maxSessoes = ' + teto + ')' };
  }
  const recentes = inicios.filter(t => agora - t < janela).length;
  if (recentes >= rajada) {
    return { ok: false, motivo: recentes + ' sessões subiram nos últimos ' + janela / 1000 + ' s (limite ' + rajada + ')' };
  }
  return { ok: true };
}

// Pedido de abrir a sessao `id` vindo da tela. Sessao que ja roda no
// servidor (reload) so reanexa e passa sempre. A vaga e reservada ANTES do
// await: sem isso 16 pedidos juntos passavam todos pela conferencia.
async function freioAbrir({ id, inicios, vivas, teto, perguntarVivas, agora = Date.now() }) {
  const r = podeSubir(inicios, agora, vivas, { teto });
  if (r.ok) inicios.push(agora);
  const reanexo = (await perguntarVivas()).includes(id);
  if (reanexo && r.ok) inicios.splice(inicios.indexOf(agora), 1);
  while (inicios.length > 50) inicios.shift();
  return reanexo || r.ok ? { ok: true } : r;
}

// Teto cheio: as sessoes vivas paradas ha mais tempo primeiro, para voce
// escolher qual fechar em vez de o Canteiro so recusar (pedido de 12/11).
// `lista` vem do servidor ({ id, ultimo, rotulo }); `nomes` cobre quem nao
// tem rotulo. Itens no formato do QuickPick; a mais parada ja vem marcada.
function paraFechar(lista, nomes, agora) {
  return lista.slice().sort((a, b) => a.ultimo - b.ultimo).map((s, i) => {
    const min = Math.floor((agora - s.ultimo) / 60000);
    const quanto = min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + (min % 60) + ' min';
    return {
      id: s.id, picked: i === 0,
      label: s.rotulo || nomes.get(s.id) || s.id,
      description: min < 1 ? 'mexeu agora' : 'parada há ' + quanto,
    };
  });
}

// Nova ordem dos canteiros que estao na aba unica (`ids`). Os de fora da
// lista ficam onde estavam; os de dentro trocam entre si nas mesmas vagas.
function reordenarNoLugar(lista, ids) {
  const vagas = [];
  lista.forEach((c, i) => { if (ids.includes(c.id)) vagas.push(i); });
  const novos = ids.map(id => lista.find(c => c.id === id)).filter(Boolean);
  if (novos.length !== ids.length || novos.length !== vagas.length) return lista;   // id estranho: nao mexe
  const r = lista.slice();
  vagas.forEach((i, n) => { r[i] = novos[n]; });
  return r;
}

// ---------- barra lateral: onde parou, faxina ----------

// Uma linha de fala do claude como ela aparece num aviso: sem marcacao de
// markdown, sem lista, sem tabela.
function linhaLimpa(l) {
  return String(l || '').replace(/\*\*|__|`/g, '').replace(/^\s*(#+|>|[-*]|\d+[.)])\s+/, '').trim();
}

// Fim do arquivo da conversa (.jsonl do claude) -> quando foi o ultimo pedido
// digitado por voce e qual foi a ultima linha que o claude disse. Linha
// cortada no comeco do pedaco lido so e pulada.
function resumoDaConversa(texto) {
  let pedido = null, fala = '';
  const linhas = String(texto || '').split('\n');
  for (let i = linhas.length - 1; i >= 0 && (pedido === null || !fala); i--) {
    let o;
    try { o = JSON.parse(linhas[i]); } catch (_) { continue; }
    if (!o || o.isSidechain || o.isMeta || o.isCompactSummary || !o.message) continue;
    const c = o.message.content;
    if (!fala && o.type === 'assistant' && Array.isArray(c)) {
      let dentro = false;
      const uteis = c.filter(x => x && x.type === 'text').map(x => x.text).join('\n').split('\n')
        .filter(l => {
          if (/^\s*```/.test(l)) { dentro = !dentro; return false; }
          return !dentro && !/^\s*\|/.test(l) && !/^\s*-{3,}\s*$/.test(l);
        })
        .map(linhaLimpa).filter(Boolean);
      if (uteis.length) fala = uteis[uteis.length - 1].slice(0, 200);
    }
    if (pedido === null && o.type === 'user') {
      const digitado = typeof c === 'string'
        ? !c.startsWith('<')
        : Array.isArray(c) && c.some(x => x && x.type === 'text') && !c.some(x => x && x.type === 'tool_result');
      if (digitado) pedido = Date.parse(o.timestamp) || null;
    }
  }
  return { pedido, fala, pergunta: /\?["')\]]*$/.test(fala) };
}

// Mesmo canteiro com outro sinal na frente ("✳ Skills para Nina") conta igual.
const chaveDoNome = nome => String(nome || '').replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase();

// O que a faxina de sexta oferece: canteiro vazio para apagar e canteiros de
// mesmo nome para juntar num so. Os vazios ficam fora dos repetidos.
function planoDaFaxina(canteiros) {
  const vazios = canteiros.filter(c => !(c.guias || []).length);
  const grupos = new Map();
  for (const c of canteiros) {
    if (!(c.guias || []).length) continue;
    const k = chaveDoNome(c.nome);
    grupos.set(k, [...(grupos.get(k) || []), c]);
  }
  const repetidos = [...grupos.values()].filter(g => g.length > 1).map(g => ({
    nome: g[0].nome, ids: g.map(c => c.id),
    pastas: g.reduce((n, c) => n + c.guias.length, 0),
  }));
  return { vazios: vazios.map(c => ({ id: c.id, nome: c.nome })), repetidos };
}

// Junta os canteiros `ids` num so: fica o que esta na lista (ou aberto, ou o
// primeiro) e recebe as pastas dos outros. Devolve a lista nova, quem ficou e
// para onde cada id que saiu foi.
function juntarCanteiros(canteiros, ids) {
  const grupo = canteiros.filter(c => ids.includes(c.id));
  const alvo = grupo.find(c => c.naLista) || grupo.find(c => c.aberto) || grupo[0];
  const saem = grupo.filter(c => c !== alvo);
  if (!alvo || !saem.length) return { canteiros, alvo, para: new Map() };
  alvo.guias = [...(alvo.guias || []), ...saem.flatMap(c => c.guias || [])];
  if (saem.some(c => c.naLista)) alvo.naLista = true;
  return { canteiros: canteiros.filter(c => !saem.includes(c)), alvo, para: new Map(saem.map(c => [c.id, alvo.id])) };
}

const dataLocal = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

// Sexta a partir das 14 h, uma vez por dia.
function horaDaFaxina(agora, ultima) {
  return agora.getDay() === 5 && agora.getHours() >= 14 && ultima !== dataLocal(agora);
}

// Imagem colada aparece na tela so como [Image #3]. A conversa salva guarda a
// imagem e o numero dela: linha do arquivo -> { dado (base64), ext } ou null.
const EXT_COLADA = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
function imagemColada(linha, n) {
  if (!linha.includes('"imagePasteIds"')) return null;   // barato: quase toda linha para aqui
  let d;
  try { d = JSON.parse(linha); } catch (_) { return null; }
  const i = Array.isArray(d.imagePasteIds) ? d.imagePasteIds.indexOf(n) : -1;
  const partes = d.message && d.message.content;
  if (i < 0 || !Array.isArray(partes)) return null;
  const im = partes.filter(p => p && p.type === 'image')[i];
  const ext = im && im.source && im.source.type === 'base64' && EXT_COLADA[im.source.media_type];
  return ext ? { dado: im.source.data, ext } : null;
}

module.exports = {
  imagemColada,
  resumoDaConversa, planoDaFaxina, juntarCanteiros, horaDaFaxina, dataLocal,
  podeSubir, freioAbrir, reordenarNoLugar, paraFechar,
  LISTA_MODELOS, linhaDeComando, settingsDoRelator, escolherPorta, pythonDoDitado, pythonDoSistema, shellDaSessao, argsDoShell,
  caminhosParaColar, nomeSeguro, migrarEstado, nomeLivre, salvoMaisNovo, UUID,
  semEnfeite, acharPorAlvo, numerar,
  recusouRetomar, rodandoAoFundo, canteirosParaReabrir,
  resolverCaminho, ehTexto,
};
