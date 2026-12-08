// Arquivos de contexto: os que mudam como a IA e os projetos funcionam.
//
// regra: CLAUDE.md, AGENTS.md, memorias, comandos, agentes, ajustes do .claude.
//        Guarda copia do conteudo, para mostrar o que mudou.
// skill: as skills sao milhares; so aparecem quando mudam.
// nota:  os outros .md (cofres do Obsidian e projetos); so quando mudam.
//
// Vigia com fs.watch do node, e nao com o do VS Code, porque o
// files.watcherExclude costuma deixar cofres grandes de fora.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IGNORAR = new Set(['node_modules', '.git', '.obsidian', '.trash', 'dist', 'build', '.next', 'venv', '.venv',
  'site-packages', '__pycache__', 'graphify-out', 'autoharness']);
const CLAUDE_USA = new Set(['commands', 'agents', 'rules', 'hooks', 'skills', 'output-styles', 'projects', 'memory']);
const MAX_COPIA = 400 * 1024;
const MAX_ITENS = 200;
const LOTE = 30;   // mais notas que isso de uma vez = programa gerando, nao alguem escrevendo

const partes = p => p.split(/[\\/]/);

// Vale para pasta e arquivo: algum pedaco do caminho fica de fora?
function ignorado(p) {
  const l = partes(p);
  for (let i = 0; i < l.length; i += 1) {
    if (IGNORAR.has(l[i])) return true;
    // Dentro do .claude so interessa o que muda o comportamento; o resto e
    // historico e cache. Em projects/<pasta>/, so a memoria.
    if (l[i] === '.claude' && i + 2 < l.length) {
      if (!CLAUDE_USA.has(l[i + 1])) return true;
      if (l[i + 1] === 'projects' && i + 3 < l.length && l[i + 3] !== 'memory') return true;
    }
  }
  return false;
}

// Vale a pena entrar nesta pasta? O 'memory' repetido deixa passar o caminho ate
// .claude/projects/<pasta>/memory.
const pulaPasta = p => ignorado([p, 'memory', 'memory', 'x'].join(path.sep));

function tipoDe(p) {
  if (ignorado(p)) return null;
  const l = partes(p);
  const nome = l[l.length - 1];
  const md = /\.md$/i.test(nome);
  const c = l.lastIndexOf('.claude');
  if (c >= 0) {
    const dentro = l.slice(c + 1);
    if (dentro[0] === 'skills') return md ? 'skill' : null;
    if (dentro.length === 1 && /^settings(\.local)?\.json$/i.test(nome)) return 'regra';
    if (dentro[0] === 'hooks') return 'regra';
    return md ? 'regra' : null;
  }
  if (/^(claude|agents|gemini)(\.local)?\.md$/i.test(nome) || nome === '.mcp.json') return 'regra';
  if (!md) return null;
  return l.slice(0, -1).some(x => /^(mem|memory|memoria|memória)$/i.test(x)) ? 'regra' : 'nota';
}

// Pasta dentro de outra ja vigiada sai; a casa inteira e a raiz do disco tambem.
function raizesUnicas(lista, casa) {
  const l = [...new Set(lista.filter(Boolean).map(p => path.resolve(p)))]
    .filter(p => p !== path.resolve(casa) && p !== path.parse(p).root);
  // Subpasta que o passeio da raiz pula (ex.: dentro de graphify-out) fica.
  return l.filter(p => !l.some(o => o !== p && p.startsWith(o + path.sep) && !pulaPasta(path.relative(o, p))));
}

function cofresDoObsidian(casa, env = process.env, plataforma = process.platform) {
  const base = plataforma === 'darwin' ? path.join(casa, 'Library', 'Application Support')
    : plataforma === 'win32' ? (env.APPDATA || '') : path.join(casa, '.config');
  try {
    const d = JSON.parse(fs.readFileSync(path.join(base, 'obsidian', 'obsidian.json'), 'utf8'));
    return Object.values(d.vaults || {}).map(v => v.path).filter(p => p && fs.existsSync(p));
  } catch (_) { return []; }
}

class Contexto {
  // estado: o que voltou do disco (ou null na primeira vez). mudou(estado): gravar e redesenhar.
  constructor({ raizes, cofres = [], casa, dirCopias, estado, mudou }) {
    Object.assign(this, { raizes, cofres, casa, dirCopias, mudou });
    this.primeira = !estado;
    // trabalhou: pasta -> { arquivo: 1 } que as conversas daquela pasta editaram
    this.estado = { ultima: 0, itens: {}, copias: {}, trabalhou: {}, ...(estado || {}) };
    this.projetos = new Map();
    this.conhecidos = new Map();   // caminho -> mtimeMs
    this.pendentes = new Set();
    this.vigias = [];
    this.timer = null;
  }

  async iniciar() {
    const comeco = Date.now();
    fs.mkdirSync(this.dirCopias, { recursive: true });
    // Vigia antes de passear: mudanca no meio do passeio nao se perde.
    this.vigiar();
    const achados = [];
    for (const r of this.raizes) await this.passear(r, achados);
    if (this.parado) return;
    const mudancas = [];
    const velhas = this.estado.raizes || this.raizes;
    for (const { p, st } of achados) {
      this.conhecidos.set(p, st.mtimeMs);
      const tipo = tipoDe(p);
      // Pasta aberta agora pela primeira vez: o que ja havia nela nao e novidade.
      const estreia = this.primeira || !velhas.some(r => p.startsWith(r + path.sep));
      if (tipo === 'regra') {
        const acao = this.conferirCopia(p, st);
        if (acao && !estreia) mudancas.push([p, acao, st.mtimeMs]);
      } else if (!estreia && Math.max(st.mtimeMs, st.birthtimeMs) > this.estado.ultima) {
        mudancas.push([p, st.birthtimeMs > this.estado.ultima ? 'novo' : 'editado', st.mtimeMs]);
      }
    }
    // So acusa apagado dentro das raizes de agora: pasta fechada nao e arquivo apagado.
    for (const p of Object.keys(this.estado.copias)) {
      if (!this.conhecidos.has(p) && this.raizDe(p) && !fs.existsSync(p) && !this.foiApagado(p)) mudancas.push([p, 'apagado', comeco]);
    }
    this.registrar(mudancas);
    this.primeira = false;
    this.pronto = true;
    this.estado.ultima = comeco;
    this.estado.raizes = this.raizes;
    this.mudou(this.estado);
  }

  parar() {
    this.parado = true;
    clearTimeout(this.timer);
    this.vigias.forEach(v => { try { v.close(); } catch (_) { /* ja fechou */ } });
  }

  raizDe(p) { return this.raizes.find(r => p === r || p.startsWith(r + path.sep)); }
  foiApagado(p) { const i = this.estado.itens[p]; return !!i && i.acao === 'apagado'; }

  async passear(dir, achados) {
    let l;
    try { l = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    const arquivos = [];
    for (const e of l) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!pulaPasta(p)) await this.passear(p, achados);
      } else if (e.isFile() && tipoDe(p)) arquivos.push(p);
    }
    for (let i = 0; i < arquivos.length; i += 64) {
      await Promise.all(arquivos.slice(i, i + 64).map(async p => {
        try { achados.push({ p, st: await fs.promises.stat(p) }); } catch (_) { /* sumiu */ }
      }));
    }
  }

  copia(p, qual) {
    return path.join(this.dirCopias, crypto.createHash('sha1').update(p).digest('hex') + '.' + qual + path.extname(p));
  }

  // Compara com a ultima copia. Mudou: a copia que voce ja tinha visto vira a
  // base do "o que mudou"; varias mudancas sem olhar contam a partir dela.
  conferirCopia(p, st) {
    if (st.size > MAX_COPIA) return null;
    let agora;
    try { agora = fs.readFileSync(p); } catch (_) { return null; }
    const ult = this.copia(p, 'ult');
    let antes = null;
    try { antes = fs.readFileSync(ult); } catch (_) { /* primeira vez */ }
    if (antes && antes.equals(agora)) { this.estado.copias[p] = 1; return this.foiApagado(p) ? 'novo' : null; }
    const item = this.estado.itens[p];
    try {
      if (antes && (!item || item.visto)) fs.writeFileSync(this.copia(p, 'base'), antes);
      fs.writeFileSync(ult, agora);
    } catch (_) { return null; }
    this.estado.copias[p] = 1;
    return antes ? 'editado' : 'novo';
  }

  vigiar() {
    for (const r of this.raizes) {
      try {
        const v = fs.watch(r, { recursive: true }, (_ev, nome) => {
          if (!nome) return;
          const p = path.join(r, String(nome));
          if (!tipoDe(p)) return;
          this.pendentes.add(p);
          const agora = Date.now();
          if (!this.timer) this.desde = agora;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.despejar(), agora - this.desde > 5000 ? 0 : 700);
        });
        v.on('error', () => { /* pasta sumiu */ });
        this.vigias.push(v);
      } catch (_) { /* sem vigia, o passeio da proxima abertura acha */ }
    }
  }

  despejar() {
    this.timer = null;
    if (this.parado) return;
    if (!this.pronto) {   // passeio ainda correndo
      this.desde = Date.now();
      this.timer = setTimeout(() => this.despejar(), 700);
      return;
    }
    const lista = [...this.pendentes];
    this.pendentes.clear();
    const mudancas = [];
    for (const p of lista) {
      let st = null;
      try { st = fs.statSync(p); } catch (_) { /* apagado */ }
      const tipo = tipoDe(p);
      if (!st || !st.isFile()) {
        if (!this.conhecidos.delete(p)) continue;
        mudancas.push([p, 'apagado', Date.now()]);
        continue;
      }
      const velho = this.conhecidos.get(p);
      if (velho === st.mtimeMs) continue;   // so leram ou mexeram em atributo
      this.conhecidos.set(p, st.mtimeMs);
      const acao = tipo === 'regra' ? this.conferirCopia(p, st) : velho === undefined ? 'novo' : 'editado';
      if (acao) mudancas.push([p, acao, st.mtimeMs]);
    }
    this.estado.ultima = Date.now();
    if (!mudancas.length) return;
    this.registrar(mudancas);
    this.mudou(this.estado);
  }

  registrar(mudancas) {
    const itens = this.estado.itens;
    const notas = new Map();
    for (const m of mudancas) {
      const tipo = tipoDe(m[0]);
      if (tipo === 'regra') { this.por(m); continue; }
      // Nota e skill apagadas so saem da lista.
      if (m[1] === 'apagado') { delete itens[m[0]]; continue; }
      const r = this.pastaDe(m[0]) + '\n' + tipo;
      if (!notas.has(r)) notas.set(r, []);
      notas.get(r).push(m);
    }
    for (const [chave, l] of notas) {
      if (l.length <= LOTE) { l.forEach(m => this.por(m)); continue; }
      const [pasta, tipo] = chave.split('\n');
      itens[pasta + path.sep + '*' + tipo] = { acao: 'lote', n: l.length, quando: Math.max(...l.map(m => m[2])), visto: false };
    }
    const soltos = Object.keys(itens).filter(p => tipoDe(p) !== 'regra').sort((a, b) => itens[b].quando - itens[a].quando);
    soltos.slice(MAX_ITENS).forEach(p => { delete itens[p]; });
  }

  // Cofre do Obsidian, ou a raiz vigiada, dona do arquivo.
  pastaDe(p) {
    return this.cofres.filter(c => p.startsWith(c + path.sep)).sort((a, b) => b.length - a.length)[0] || this.raizDe(p) || path.dirname(p);
  }

  por([p, acao, quando]) {
    const antes = this.estado.itens[p];
    // Nasceu e foi editado antes de voce ver: continua sendo novo.
    const fica = antes && !antes.visto && antes.acao === 'novo' && acao === 'editado' ? 'novo' : acao;
    this.estado.itens[p] = { acao: fica, quando, visto: false };
  }

  // Subpasta que e um projeto a parte: tem regras, git ou cofre proprios.
  ehProjeto(dir) {
    if (!this.projetos.has(dir)) {
      this.projetos.set(dir, ['CLAUDE.md', '.claude', '.git', '.obsidian'].some(n => fs.existsSync(path.join(dir, n))));
    }
    return this.projetos.get(dir);
  }

  // O arquivo e desta pasta? Sao dela: o que esta nela (menos os projetos de
  // dentro), o que vale para tudo, a memoria dela e o que as conversas dela editaram.
  pertence(p, pasta) {
    if ((this.estado.trabalhou[pasta] || {})[p]) return true;
    const geral = path.join(this.casa, '.claude') + path.sep;
    if (p.startsWith(geral)) {
      const l = partes(p.slice(geral.length));
      return l[0] !== 'projects' || l[1] === pasta.replace(/[^a-z0-9]/gi, '-');
    }
    const dir = path.dirname(p);
    if (tipoDe(p) === 'regra' && pasta.startsWith(dir + path.sep)) return true;   // pasta acima: o claude le tambem
    if (!p.startsWith(pasta + path.sep)) return false;
    for (let d = dir; d.length > pasta.length; d = path.dirname(d)) {
      if (!partes(d).includes('.claude') && this.ehProjeto(d)) return false;
    }
    return true;
  }

  // Fim de resposta: anota os arquivos que a conversa escreveu.
  anotarTrabalho(pasta, caminhos) {
    const m = this.estado.trabalhou[pasta] || (this.estado.trabalhou[pasta] = {});
    const novos = caminhos.filter(p => tipoDe(p) && !m[p]);
    if (!novos.length) return;
    novos.forEach(p => { m[p] = 1; });
    Object.keys(m).slice(0, -500).forEach(p => { delete m[p]; });
    this.mudou(this.estado);
  }

  visto(p, pasta) {
    const todos = pasta ? Object.keys(this.estado.itens).filter(x => this.pertence(x, pasta)) : Object.keys(this.estado.itens);
    const l = p ? [this.estado.itens[p]] : todos.map(x => this.estado.itens[x]);
    l.forEach(i => { if (i) i.visto = true; });
    this.mudou(this.estado);
  }

  onde(p) {
    const l = partes(p);
    const c = l.lastIndexOf('.claude');
    const geral = p.startsWith(path.join(this.casa, '.claude') + path.sep);
    if (l.includes('memory') && c >= 0) return 'memória da IA';
    if (geral) return 'vale para tudo';
    const pasta = path.dirname(p);
    const raiz = this.raizDe(p);
    const rel = raiz ? path.join(path.basename(raiz), path.relative(raiz, pasta)) : pasta;
    return partes(rel).slice(-2).join(' › ');
  }

  // O que a lateral desenha.
  lista(pasta) {
    const minha = p => !pasta || this.pertence(p, pasta);
    const itens = this.estado.itens;
    const monta = p => {
      const i = itens[p] || {};
      const l = partes(p);
      const lote = i.acao === 'lote';
      const pasta = path.dirname(p);
      return {
        caminho: p, lote,
        nome: lote ? i.n + (p.endsWith('*skill') ? ' skills' : ' notas') + ' de uma vez'
          : /^skill\.md$/i.test(l[l.length - 1]) ? l[l.length - 2] : /^(claude|agents|gemini)/i.test(l[l.length - 1]) ? l[l.length - 1] : l[l.length - 1].replace(/\.md$/i, ''),
        onde: lote ? path.basename(pasta) : this.onde(p),
        acao: i.acao || '', quando: i.quando || this.conhecidos.get(p) || 0,
        novo: !!i.acao && !i.visto,
        mudou: i.acao === 'editado' && tipoDe(p) === 'regra' && fs.existsSync(this.copia(p, 'base')),
        obsidian: !lote && i.acao !== 'apagado' && /\.md$/i.test(p) && this.cofres.some(c => p.startsWith(c + path.sep)),
      };
    };
    const ordem = (a, b) => (b.novo - a.novo) || (b.quando - a.quando);
    this.projetos.clear();
    const chaves = Object.keys(itens).filter(minha);
    const regras = new Set([...this.conhecidos.keys()].filter(p => tipoDe(p) === 'regra' && minha(p)));
    chaves.filter(p => tipoDe(p) === 'regra' || tipoDe(p) === 'skill').forEach(p => regras.add(p));
    // Skills em lote tem '*skill' no fim do caminho e nao sao arquivo.
    const lotes = chaves.filter(p => itens[p].acao === 'lote');
    const notas = chaves.filter(p => tipoDe(p) === 'nota');
    return {
      regras: [...[...regras], ...lotes.filter(p => p.endsWith('*skill'))].map(monta).sort(ordem).slice(0, 60),
      notas: [...notas, ...lotes.filter(p => p.endsWith('*nota'))].map(monta).sort(ordem).slice(0, 40),
    };
  }
}

// Arquivos que a conversa escreveu, pelas linhas do transcrito do claude.
function escritosNaConversa(texto) {
  const achados = new Set();
  for (const linha of texto.split('\n')) {
    if (!linha.includes('"tool_use"') || !linha.includes('file_path')) continue;
    let d;
    try { d = JSON.parse(linha); } catch (_) { continue; }   // a primeira pode vir cortada
    const c = d && d.message && d.message.content;
    for (const x of Array.isArray(c) ? c : []) {
      if (x.type === 'tool_use' && /^(Write|Edit|MultiEdit)$/.test(x.name) && x.input && typeof x.input.file_path === 'string') achados.add(path.normalize(x.input.file_path));
    }
  }
  return [...achados];
}

module.exports = { escritosNaConversa, Contexto, tipoDe, ignorado, raizesUnicas, cofresDoObsidian };
