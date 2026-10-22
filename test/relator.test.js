const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RELATOR = path.join(__dirname, '..', 'relator.js');

function rodar(args, stdin, env) {
  return spawnSync(process.execPath, [RELATOR, ...args], {
    input: stdin, encoding: 'utf8', env: { ...process.env, CANTEIRO_STATUSLINE_ORIGINAL: '', ...env },
  });
}

test('status grava modelo e esforco reais da sessao', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-teste-'));
  const r = rodar(['status'], JSON.stringify({
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'medium' },
  }), { CANTEIRO_SESSAO: 'sabc1', CANTEIRO_ESTADO: dir });
  assert.strictEqual(r.status, 0);
  const e = JSON.parse(fs.readFileSync(path.join(dir, 'sabc1.status.json'), 'utf8'));
  assert.strictEqual(e.modelo, 'claude-opus-5-5');
  assert.strictEqual(e.nomeModelo, 'Opus 5.5');
  assert.strictEqual(e.esforco, 'medium');
});

test('hook vira evento: stop = respondeu, notification = atencao', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-teste-'));
  const env = { CANTEIRO_SESSAO: 'sabc2', CANTEIRO_ESTADO: dir };
  rodar(['evento', 'stop'], '{}', env);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sabc2.evento.json'), 'utf8')).tipo, 'respondeu');
  rodar(['evento', 'notification'], JSON.stringify({ message: 'Claude needs your permission' }), env);
  const e = JSON.parse(fs.readFileSync(path.join(dir, 'sabc2.evento.json'), 'utf8'));
  assert.strictEqual(e.tipo, 'atencao');
  assert.strictEqual(e.mensagem, 'Claude needs your permission');
});

// Campos reais capturados de um hook Stop em 19/10 — e assim que o painel
// descobre a qual conversa ele pertence.
test('evento guarda a conversa e o arquivo que o claude informou', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-teste-'));
  const payload = {
    hook_event_name: 'Stop',
    session_id: 'a0000006-0000-4000-8000-000000000006',
    cwd: 'C:\\Users\\dev\\IA',
    transcript_path: 'C:\\Users\\dev\\.claude\\projects\\C--Users-dev-IA\\a0000006-0000-4000-8000-000000000006.jsonl',
  };
  rodar(['evento', 'stop'], JSON.stringify(payload), { CANTEIRO_SESSAO: 'sabc4', CANTEIRO_ESTADO: dir });
  const e = JSON.parse(fs.readFileSync(path.join(dir, 'sabc4.evento.json'), 'utf8'));
  assert.strictEqual(e.conversa, payload.session_id);
  assert.strictEqual(e.transcrito, payload.transcript_path);
});

// SessionStart registra a conversa na abertura, sem contar como resposta.
test('evento de inicio registra a conversa com tipo proprio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-teste-'));
  const payload = {
    hook_event_name: 'SessionStart', source: 'startup',
    session_id: 'a0000007-0000-4000-8000-000000000007',
    transcript_path: 'C:\\x\\a0000007-0000-4000-8000-000000000007.jsonl',
  };
  rodar(['evento', 'inicio'], JSON.stringify(payload), { CANTEIRO_SESSAO: 'sabc5', CANTEIRO_ESTADO: dir });
  const e = JSON.parse(fs.readFileSync(path.join(dir, 'sabc5.evento.json'), 'utf8'));
  assert.strictEqual(e.tipo, 'inicio');
  assert.strictEqual(e.conversa, payload.session_id);
  assert.strictEqual(e.transcrito, payload.transcript_path);
});

test('id de sessao estranho nao escreve fora da pasta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-teste-'));
  rodar(['evento', 'stop'], '{}', { CANTEIRO_SESSAO: '..\\..\\x', CANTEIRO_ESTADO: dir });
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('repassa o stdin para a status line original', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteiro-teste-'));
  const eco = path.join(dir, 'eco.js');
  fs.writeFileSync(eco, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write('ORIG:'+JSON.parse(s).model.id))");
  const r = rodar(['status'], JSON.stringify({ model: { id: 'm1' } }), {
    CANTEIRO_SESSAO: 'sabc3', CANTEIRO_ESTADO: dir,
    CANTEIRO_STATUSLINE_ORIGINAL: `"${process.execPath}" "${eco}"`,
  });
  assert.strictEqual(r.stdout, 'ORIG:m1');
});
