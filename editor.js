// O lado do VS Code da ponte (ponte.js): mudanca lado a lado, erros e o que
// esta selecionado no editor.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { criar } = require('./ponte');

const ESQUEMA = 'canteiro-mudanca';

// Arquivos de mentira, na memoria: o antes e o depois de cada mudanca. O
// "depois" aceita edicao, e salvar vale como aceitar.
class Memoria {
  constructor() {
    this.arquivos = new Map();
    this.mudou = new vscode.EventEmitter();
    this.onDidChangeFile = this.mudou.event;
    this.aoSalvar = () => {};
  }
  por(uri, texto) { this.arquivos.set(uri.toString(), { dados: Buffer.from(texto, 'utf8'), mtime: Date.now() }); }
  tirar(uri) { this.arquivos.delete(uri.toString()); }
  pegar(uri) {
    const a = this.arquivos.get(uri.toString());
    if (!a) throw vscode.FileSystemError.FileNotFound(uri);
    return a;
  }
  watch() { return new vscode.Disposable(() => {}); }
  stat(uri) {
    const a = this.pegar(uri);
    const so = uri.query === 'antes' ? { permissions: vscode.FilePermission.Readonly } : {};
    return { type: vscode.FileType.File, ctime: 0, mtime: a.mtime, size: a.dados.length, ...so };
  }
  readFile(uri) { return this.pegar(uri).dados; }
  writeFile(uri, dados) {
    if (uri.query === 'antes') throw vscode.FileSystemError.NoPermissions(uri);
    this.arquivos.set(uri.toString(), { dados: Buffer.from(dados), mtime: Date.now() });
    this.aoSalvar(uri);
  }
  readDirectory() { return []; }
  createDirectory() { throw vscode.FileSystemError.NoPermissions(); }
  delete() { throw vscode.FileSystemError.NoPermissions(); }
  rename() { throw vscode.FileSystemError.NoPermissions(); }
}

function iniciar(contexto, dirClaude) {
  const memoria = new Memoria();
  const abertas = new Map();   // uri do depois -> { nome, ligacao, terminar }
  const noEditor = u => u.scheme === 'file' || u.scheme === 'untitled';
  const compartilha = () => vscode.workspace.getConfiguration('canteiro').get('compartilharEditor', true);

  const abaDe = chave => vscode.window.tabGroups.all.flatMap(g => g.tabs)
    .find(t => t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === chave);

  async function fecharAba(chave) {
    const aba = abaDe(chave);
    if (!aba) return;
    // Mexida e nao salva: o VS Code perguntaria se quer salvar o faz de conta.
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === chave);
    if (doc && doc.isDirty) await doc.save();
    const nova = abaDe(chave);
    if (nova) await vscode.window.tabGroups.close(nova, true);
  }

  async function mostrarMudanca({ old_file_path, new_file_path, new_file_contents, tab_name }, { ligacao, sinal }) {
    const alvo = new_file_path || old_file_path;
    let antes = '';
    try { antes = fs.readFileSync(old_file_path, 'utf8'); } catch (_) { /* arquivo novo */ }
    const id = crypto.randomUUID().slice(0, 8);
    const base = vscode.Uri.from({ scheme: ESQUEMA, path: '/' + id + '/' + path.basename(alvo) });
    const esq = base.with({ query: 'antes' }), dir = base.with({ query: 'depois' });
    const chave = dir.toString();
    memoria.por(esq, antes);
    memoria.por(dir, new_file_contents);

    let terminar;
    const resposta = new Promise(ok => { terminar = ok; });
    abertas.set(chave, { nome: tab_name, ligacao, terminar });
    sinal.addEventListener('abort', () => terminar(['DIFF_REJECTED', tab_name]));
    // Ao lado: por cima da aba do Canteiro esconderia a conversa.
    const grupo = vscode.window.tabGroups.all.find(g => g.activeTab && !ehCanteiro(g.activeTab));
    try {
      await vscode.commands.executeCommand('vscode.diff', esq, dir, '✻ ' + path.basename(alvo) + ' (mudança do claude)', {
        preview: false, preserveFocus: true,
        viewColumn: grupo ? grupo.viewColumn : vscode.ViewColumn.Beside,
      });
      return await resposta;
    } finally {
      abertas.delete(chave);
      await Promise.resolve(fecharAba(chave)).catch(() => {});
      memoria.tirar(esq);
      memoria.tirar(dir);
    }
  }

  const ehCanteiro = aba => aba.input instanceof vscode.TabInputWebview && /canteiro/i.test(aba.input.viewType);

  function responderAba(uri, aceitar) {
    const ativa = vscode.window.tabGroups.activeTabGroup.activeTab;
    const chave = uri && abertas.has(uri.toString()) ? uri.toString()
      : ativa && ativa.input instanceof vscode.TabInputTextDiff ? ativa.input.modified.toString() : '';
    const m = abertas.get(chave);
    if (!m) return;
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === chave);
    m.terminar(aceitar && doc ? ['FILE_SAVED', doc.getText()] : ['DIFF_REJECTED', m.nome]);
  }

  // Com salvamento automatico ligado, salvar nao quer dizer "aceito".
  memoria.aoSalvar = uri => {
    const m = abertas.get(uri.toString());
    if (!m || vscode.workspace.getConfiguration('files').get('autoSave', 'off') !== 'off') return;
    m.terminar(['FILE_SAVED', memoria.pegar(uri).dados.toString('utf8')]);
  };

  function erros({ uri }) {
    const so = uri ? vscode.Uri.parse(uri.includes('://') ? uri : vscode.Uri.file(uri).toString()) : null;
    const lista = so ? [[so, vscode.languages.getDiagnostics(so)]] : vscode.languages.getDiagnostics();
    return [JSON.stringify(lista.map(([u, ds]) => ({
      uri: u.toString(true),
      diagnostics: ds.map(d => ({
        message: d.message, severity: vscode.DiagnosticSeverity[d.severity], source: d.source,
        range: { start: { line: d.range.start.line, character: d.range.start.character },
          end: { line: d.range.end.line, character: d.range.end.character } },
        code: d.code && typeof d.code === 'object' ? d.code.value : d.code,
      })),
    })), null, 2)];
  }

  const ponte = criar({
    dirClaude,
    versao: contexto.extension.packageJSON.version,
    pastas: () => (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath),
    ferramentas: {
      openDiff: {
        descricao: 'Open a diff for the file and wait for the answer',
        campos: { old_file_path: true, new_file_path: true, new_file_contents: true, tab_name: true },
        rodar: mostrarMudanca,
      },
      close_tab: {
        descricao: 'Close a diff tab', campos: { tab_name: true },
        rodar: async ({ tab_name }, { ligacao }) => {   // respondeu pelo terminal
          for (const m of [...abertas.values()]) if (m.ligacao === ligacao && m.nome === tab_name) m.terminar(['DIFF_REJECTED', tab_name]);
          return ['TAB_CLOSED'];
        },
      },
      closeAllDiffTabs: {
        descricao: 'Close all diff tabs of this session', campos: {},
        rodar: async (_a, { ligacao }) => {
          const minhas = [...abertas.values()].filter(m => m.ligacao === ligacao);
          for (const m of minhas) m.terminar(['DIFF_REJECTED', m.nome]);
          return ['CLOSED_' + minhas.length + '_DIFF_TABS'];
        },
      },
      getDiagnostics: {
        descricao: 'Get language diagnostics from the editor', campos: { uri: false },
        rodar: async a => erros(a),
      },
    },
    aoLigar: ligacao => { if (ultima) ponte.avisar('selection_changed', ultima, ligacao); },
  });

  // ---------- o que esta aberto e selecionado ----------
  const NADA = { text: '', filePath: '', fileUrl: '',
    selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, isEmpty: true } };
  let ultima = null;
  let espera = null;
  function mandar(nova) {
    if (JSON.stringify(nova) === JSON.stringify(ultima)) return;
    ultima = nova;
    clearTimeout(espera);
    espera = setTimeout(() => ponte.avisar('selection_changed', ultima), 250);
  }
  // Clicar no Canteiro tira o foco do editor, mas a selecao continua valendo.
  function olhar(ed) {
    if (!compartilha()) return ultima && mandar(NADA);
    if (!ed || !noEditor(ed.document.uri)) return;
    const { document: d, selection: s } = ed;
    mandar({
      text: d.getText(s), filePath: d.uri.fsPath, fileUrl: d.uri.toString(),
      selection: { start: { line: s.start.line, character: s.start.character },
        end: { line: s.end.line, character: s.end.character }, isEmpty: s.isEmpty },
    });
  }
  olhar(vscode.window.activeTextEditor);

  contexto.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(ESQUEMA, memoria, { isCaseSensitive: true }),
    vscode.commands.registerCommand('canteiro.aceitarMudanca', uri => responderAba(uri, true)),
    vscode.commands.registerCommand('canteiro.recusarMudanca', uri => responderAba(uri, false)),
    vscode.window.onDidChangeTextEditorSelection(e => olhar(e.textEditor)),
    vscode.window.onDidChangeActiveTextEditor(olhar),
    vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
      for (const t of closed) {
        if (t.input instanceof vscode.TabInputTextDiff) {
          const m = abertas.get(t.input.modified.toString());
          if (m && !abaDe(t.input.modified.toString())) m.terminar(['DIFF_REJECTED', m.nome]);
        }
        // Fechou o arquivo que ia junto com o pedido: para de mandar.
        const u = t.input && t.input.uri;
        if (u && ultima && u.toString() === ultima.fileUrl
          && !vscode.window.visibleTextEditors.some(e => e.document.uri.toString() === ultima.fileUrl)) mandar(NADA);
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => ponte.anotar()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('canteiro.compartilharEditor')) olhar(vscode.window.activeTextEditor);
    }),
    { dispose: () => ponte.desligar() },
  );
  return ponte;
}

// "@arquivo#L5-10" do trecho selecionado, como o claude le no prompt.
function citacao(ed, pasta) {
  const { document: d, selection: s } = ed;
  let cam = d.uri.fsPath;
  const rel = pasta ? path.relative(pasta, cam) : '';
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) cam = rel;
  else if (cam.startsWith(os.homedir() + path.sep) && process.platform !== 'win32') cam = '~' + cam.slice(os.homedir().length);
  // Selecao que termina no comeco da linha de baixo nao inclui essa linha.
  const fim = s.end.character === 0 && s.end.line > s.start.line ? s.end.line : s.end.line + 1;
  const linhas = s.isEmpty ? '' : '#L' + (s.start.line + 1) + (fim > s.start.line + 1 ? '-' + fim : '');
  return /\s/.test(cam) ? '@"' + cam + linhas + '" ' : '@' + cam + linhas + ' ';
}

module.exports = { iniciar, citacao };
