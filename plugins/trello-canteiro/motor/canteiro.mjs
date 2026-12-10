#!/usr/bin/env node
// Motor do canteiro ↔ Trello. Vive dentro do complemento trello-canteiro e roda em qualquer projeto.
// Uma SESSÃO do Claude Code = um cartão ligado (CLAUDE_CODE_SESSION_ID ou session_id do hook).
// Vários usuários e várias sessões podem trabalhar no mesmo cartão: cada sessão marca os seus
// comentários com "sessão xxxxxxxx", e etiqueta/membro só saem quando não resta sessão aberta.
// Tarefa de outro quadro → trabalha num cartão GÊMEO no quadro de Tarefas (ligado ao original).
//
//   quadros | listar [--quadro <id|nome>] | escolher <id|url|nome> | status | nota <texto>
//   encerrar [texto] | configurar <token> | quem | relatorio [hoje|ontem|AAAA-MM-DD] [--quadro <nome>] [--trello]
//   hook-arquivo | hook-atividade | hook-batida | hook-fim   (JSON no stdin)     [--json em todos]
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, readdirSync, renameSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, relative, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const PASTA = join(homedir(), ".trello-cli", "canteiro");
const CONFIG = join(homedir(), ".trello-cli", "canteiro.json"); // { quadroTarefas }
const JSON_OUT = process.argv.includes("--json");
const [cmd, ...args] = process.argv.slice(2).filter((a) => a !== "--json");
const cfg = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : {};
const QUADRO_TAREFAS = cfg.quadroTarefas || "Rangel OS · Tarefas";
const LISTA_ANDAMENTO = /em andamento/i, LISTAS_DE_PARTIDA = /entrada|a fazer/i;
const ETIQ_SESSAO = "🟢 Em sessão", CHECKLIST_ARQ = "📁 Arquivos mexidos (canteiro)", MARCA = "⏱ **Canteiro (Claude Code)**", GEMEO = "🔗 Gêmeo de:";
const LIMITE_OCIOSO = 20 * 60, // só o prompt do usuário marca atividade: 20 min sem prompt, o relógio para
      LIMITE_ENCERRA = 4 * 60 * 60, // 4 h sem prompt: a sessão encerra sozinha (Luan, 10/12/2026), mesmo que o Claude Code siga aberto
      MAX_ITENS_CHECKLIST = 60;

const sair = (obj, codigo = 0) => { console.log(JSON_OUT ? JSON.stringify(obj) : (obj.texto ?? JSON.stringify(obj))); process.exit(codigo); };
const falhar = (msg) => sair({ ok: false, erro: msg, texto: msg }, 1);
const lerStdin = () => { try { const t = readFileSync(0, "utf8"); return t ? JSON.parse(t) : {}; } catch { return {}; } };
let DADOS_HOOK = cmd?.startsWith("hook-") ? lerStdin() : {};
const SESSAO = process.env.CLAUDE_CODE_SESSION_ID || DADOS_HOOK.session_id || "";
const SESSAO_CURTA = SESSAO ? SESSAO.slice(0, 8) : "local";
const ESTADO = process.env.TRELLO_CANTEIRO_ESTADO || join(PASTA, `${SESSAO || "sem-sessao-" + basename(RAIZ)}.json`);
if (!cmd) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 10).join("\n")); process.exit(0); }

// ---------- estado da sessão ----------
const lerEstado = () => (existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, "utf8")) : null);
const gravarEstado = (e) => { mkdirSync(PASTA, { recursive: true }); writeFileSync(ESTADO, JSON.stringify(e, null, 2)); };
const agora = () => Date.now();
const fmtTempo = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`; };
const fmtHora = (t = agora()) => new Date(t).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
function contarAtividade(e) { const t = agora(); if (e.ultimoEvento) e.segundos += Math.min((t - e.ultimoEvento) / 1000, LIMITE_OCIOSO); e.ultimoEvento = t; }
const segundosAgora = (e) => e.segundos + (e.ultimoEvento ? Math.min((agora() - e.ultimoEvento) / 1000, LIMITE_OCIOSO) : 0);
const totalTarefa = (e) => Math.max(segundosAgora(e), e.totalRodape != null ? e.totalRodape + Math.max(0, segundosAgora(e) - (e.somadoNoRodape ?? 0)) : 0);
const resumoEstado = (e) => ({ ligado: true, cartao: e.cardName, url: e.cardUrl, quadro: e.boardName, lista: e.listName ?? null, origem: e.origemUrl ?? null, inicio: e.inicio, segundos: Math.round(segundosAgora(e)), segundosBase: Math.round(e.segundos), ultimoEvento: e.ultimoEvento ?? null, totalTarefa: Math.round(totalTarefa(e)), limiteOcioso: LIMITE_OCIOSO, limiteEncerra: LIMITE_ENCERRA, agora: agora(), arquivos: Object.keys(e.arquivos).length, pendentes: e.pendentes.length, notas: e.notas ?? 0, sessao: SESSAO_CURTA });

// ---------- comandos que não precisam do Trello ----------
if (cmd === "configurar") {
  const token = (args[0] || "").trim(); if (!/^[0-9a-f]{64,}$/i.test(token)) falhar("Informe o token do Trello (uma sequência longa de letras e números).");
  const chave = JSON.parse(readFileSync(join(AQUI, "chave.json"), "utf8")).apiKey;
  const pastaCfg = join(homedir(), ".trello-cli", "default"); mkdirSync(pastaCfg, { recursive: true });
  writeFileSync(join(pastaCfg, "config.json"), JSON.stringify({ apiKey: chave, token }, null, 2), { mode: 0o600 });
  sair({ ok: true, texto: "Token gravado. Conferindo..." });
}
// Sessão parada há LIMITE_ENCERRA (Claude Code fechado sem o evento de fim, ou aberto e esquecido): encerra sozinha.
// Cada arquivo é reivindicado por rename antes, para duas sessões nunca encerrarem a mesma; o encerramento
// roda o próprio motor (hook-fim) com o estado reivindicado, então posta o mesmo comentário de sempre.
const ociosaDemais = (e) => !!e?.ultimoEvento && agora() - e.ultimoEvento >= LIMITE_ENCERRA * 1000;
async function encerrarSozinha(arquivo, e) {
  const reivindicado = arquivo + ".encerrando";
  try { renameSync(arquivo, reivindicado); } catch { return false; }
  const nome = basename(arquivo, ".json"), sessao = nome.startsWith("sem-sessao-") ? "" : nome;
  const motivo = `encerrada sozinha: ${fmtTempo(LIMITE_ENCERRA)} sem prompt (último prompt ${fmtHora(e.ultimoEvento)})`;
  const codigo = await new Promise((res) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), "hook-fim", motivo, "--json"], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: sessao, TRELLO_CANTEIRO_ESTADO: reivindicado }, stdio: ["ignore", "ignore", "ignore"] });
    p.on("error", () => res(1)); p.on("exit", (c) => res(c ?? 1));
  });
  if (existsSync(reivindicado)) { try { renameSync(reivindicado, arquivo); } catch {} return false; } // não encerrou (sem rede?): volta e tenta no próximo status
  return codigo === 0;
}
async function varrerAbandonadas() {
  if (!existsSync(PASTA)) return [];
  const feitas = [];
  for (const f of readdirSync(PASTA)) {
    if (!f.endsWith(".json")) continue; const arquivo = join(PASTA, f); if (arquivo === ESTADO) continue;
    let e; try { e = JSON.parse(readFileSync(arquivo, "utf8")); } catch { continue; }
    if (ociosaDemais(e) && (await encerrarSozinha(arquivo, e))) feitas.push(e.cardName);
  }
  return feitas;
}
if (cmd === "status") {
  const varridas = await varrerAbandonadas();
  const propria = lerEstado();
  if (ociosaDemais(propria) && (await encerrarSozinha(ESTADO, propria))) sair({ ligado: false, encerradaSozinha: true, cartao: propria.cardName, varridas, texto: `Sessão encerrada sozinha: ${fmtTempo(LIMITE_ENCERRA)} sem prompt (cartão "${propria.cardName}").` });
  const e = lerEstado(); if (e && e.totalRodape == null) { try { const { GET: ler } = await import("./_api.mjs"); e.totalRodape = lerTotalRodape((await ler(`/cards/${e.cardId}`, { fields: "desc" })).desc); gravarEstado(e); } catch { /* sem token ou sem rede: mostra só esta sessão */ } } sair(e ? { ...resumoEstado(e), varridas, texto: `Cartão: ${e.cardName}\n${e.cardUrl}\nQuadro: ${e.boardName}\nInício: ${fmtHora(e.inicio)} · tempo trabalhado: ${fmtTempo(segundosAgora(e))} · na tarefa (todas as sessões): ${fmtTempo(totalTarefa(e))}\nArquivos mexidos: ${Object.keys(e.arquivos).length} (${e.pendentes.length} ainda não registrados)` } : { ligado: false, varridas, texto: "Nenhuma tarefa ligada nesta sessão." }); }
if (cmd.startsWith("hook-") && !lerEstado()) process.exit(0);
if (cmd === "hook-atividade") { const e = lerEstado(); contarAtividade(e); gravarEstado(e); process.exit(0); }
if (cmd === "hook-arquivo") {
  const e = lerEstado(); const p = DADOS_HOOK.tool_input?.file_path || DADOS_HOOK.tool_input?.notebook_path || DADOS_HOOK.file_path;
  if (p) { let rel = relative(RAIZ, p) || p; if (rel.startsWith("..")) rel = p; e.arquivos[rel] = (e.arquivos[rel] ?? 0) + 1; if (!e.pendentes.includes(rel)) e.pendentes.push(rel); }
  gravarEstado(e); process.exit(0);
}

// ---------- Trello ----------
const temToken = (process.env.TRELLO_KEY && process.env.TRELLO_TOKEN) || (() => { const a = join(homedir(), ".trello-cli", "default", "config.json"); if (!existsSync(a)) return false; try { const c = JSON.parse(readFileSync(a, "utf8")); return Boolean(c.apiKey && c.token); } catch { return false; } })();
if (!temToken) {
  sair({ ok: false, semToken: true, erro: "Falta o token do Trello nesta máquina.", chave: JSON.parse(readFileSync(join(AQUI, "chave.json"), "utf8")).apiKey, texto: "Falta o token do Trello nesta máquina. Rode: /trello configurar <token>" }, 1);
}
const api = await import("./_api.mjs");
const { GET, POST, PUT, chamar } = api;
const DELETE = (c, p) => chamar("DELETE", c, p);
const shortUrl = (c) => `https://trello.com/c/${c.shortLink}`;

async function acharQuadro(parte) {
  const bs = await GET("/members/me/boards", { fields: "name,url", filter: "open" });
  if (/^[0-9a-f]{24}$/.test(parte)) return bs.find((b) => b.id === parte) ?? (await GET(`/boards/${parte}`, { fields: "name,url" }));
  const q = bs.find((b) => b.name === parte) ?? bs.find((b) => b.name.toLowerCase().includes(parte.toLowerCase()));
  if (!q) throw new Error(`Quadro não encontrado: ${parte}. Quadros: ${bs.map((b) => b.name).join(" | ")}`);
  return q;
}
async function cartoesDoQuadro(q) {
  const [cards, lists] = await Promise.all([GET(`/boards/${q.id}/cards`, { fields: "name,idList,shortLink,url,idLabels,desc", filter: "open" }), GET(`/boards/${q.id}/lists`, { fields: "name" })]);
  const nomeLista = Object.fromEntries(lists.map((l) => [l.id, l.name]));
  return cards.map((c) => ({ ...c, lista: nomeLista[c.idList] }));
}
async function etiquetaSessao(idBoard) {
  const ls = await GET(`/boards/${idBoard}/labels`, { fields: "name", limit: 200 });
  return ls.find((l) => l.name === ETIQ_SESSAO) ?? (await POST("/labels", { name: ETIQ_SESSAO, color: "green", idBoard }));
}
function lerTotalRodape(desc) {
  const i = (desc ?? "").indexOf(MARCA); if (i < 0) return 0;
  const m = desc.slice(i).match(/tempo trabalhado: (?:(\d+)h )?(\d+)m/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 : 0;
}
async function atualizarRodape(e, encerrando = false) {
  const card = await GET(`/cards/${e.cardId}`, { fields: "desc" });
  const i = card.desc.indexOf(MARCA);
  const antes = i >= 0 ? card.desc.slice(0, i) : card.desc;
  // o rodapé soma o tempo de TODAS as sessões (de todo mundo): lê o total atual e acrescenta o que esta sessão ainda não somou
  const totalAntes = lerTotalRodape(card.desc);
  const novoDesta = segundosAgora(e) - (e.somadoNoRodape ?? 0);
  const total = totalAntes + Math.max(0, novoDesta);
  e.somadoNoRodape = segundosAgora(e); e.totalRodape = total;
  const linha = `${MARCA} — tempo trabalhado: ${fmtTempo(total)} · arquivos: ${Object.keys(e.arquivos).length}+ · última atividade: ${fmtHora()} (${encerrando ? "sessão encerrada" : "em sessão"})`;
  await PUT(`/cards/${e.cardId}`, { desc: antes.replace(/\s+$/, "") + "\n\n" + linha });
}
async function registrarArquivos(e) {
  if (!e.pendentes.length) return [];
  const cks = await GET(`/cards/${e.cardId}/checklists`, { fields: "name", checkItems: "all", checkItem_fields: "name" });
  let ck = cks.find((c) => c.name === CHECKLIST_ARQ);
  if (!ck) ck = { ...(await POST("/checklists", { idCard: e.cardId, name: CHECKLIST_ARQ })), checkItems: [] };
  const ja = new Set(ck.checkItems.map((i) => i.name));
  for (const a of e.pendentes) if (!ja.has(a) && ja.size < MAX_ITENS_CHECKLIST) { await POST(`/checklists/${ck.id}/checkItems`, { name: a }); ja.add(a); }
  const lista = e.pendentes.slice(); e.pendentes = []; return lista;
}
const comentar = (e, texto) => POST(`/cards/${e.cardId}/actions/comments`, { text: texto });
const marcaSessao = () => `(sessão ${SESSAO_CURTA})`;
// sessões ainda abertas no cartão, pelos comentários do canteiro: "iniciada (sessão x)" sem "encerrada (sessão x)" depois
async function sessoesAbertas(cardId) {
  const acoes = await GET(`/cards/${cardId}/actions`, { filter: "commentCard", limit: 200, fields: "data,date,idMemberCreator" });
  const abertas = new Map(); // sessão → membro
  for (const a of acoes.slice().reverse()) { // mais antigas primeiro
    const t = a.data?.text ?? ""; const m = t.match(/\(sessão ([0-9a-f]{8}|local)\)/); if (!m) continue;
    if (/Sessão iniciada/.test(t)) abertas.set(m[1], a.idMemberCreator); else if (/Sessão encerrada/.test(t)) abertas.delete(m[1]);
  }
  return abertas;
}
// cartão de outro quadro → gêmeo no quadro de Tarefas
async function gemeoEmTarefas(card) {
  const tarefas = await acharQuadro(QUADRO_TAREFAS);
  if (card.idBoard === tarefas.id) return { card, criado: false };
  const existentes = await cartoesDoQuadro(tarefas);
  const marca = `${GEMEO} ${shortUrl(card)}`;
  let g = existentes.find((c) => (c.desc ?? "").includes(marca));
  let criado = false;
  if (!g) {
    const [listas, etiqOrig, etiqTarefas] = await Promise.all([GET(`/boards/${tarefas.id}/lists`, { fields: "name" }), GET(`/cards/${card.id}/labels`, { fields: "name,color" }), GET(`/boards/${tarefas.id}/labels`, { fields: "name,color", limit: 200 })]);
    const dest = listas.find((l) => LISTA_ANDAMENTO.test(l.name)) ?? listas[0];
    const ids = [];
    for (const l of etiqOrig) { if (!l.name) continue; let t = etiqTarefas.find((x) => x.name === l.name); if (!t) t = await POST("/labels", { name: l.name, color: l.color || "null", idBoard: tarefas.id }); ids.push(t.id); }
    const origem = await GET(`/cards/${card.id}`, { fields: "desc,due,idBoard" });
    const quadroOrig = await GET(`/boards/${origem.idBoard}`, { fields: "name" });
    g = await POST("/cards", { idList: dest.id, pos: "top", name: card.name, idLabels: ids.join(","), due: origem.due ?? "", desc: `${marca} (${quadroOrig.name})\n\n${origem.desc ?? ""}`.trim() });
    await POST(`/cards/${g.id}/attachments`, { url: shortUrl(card), name: `Original em ${quadroOrig.name}` });
    await POST(`/cards/${card.id}/attachments`, { url: `https://trello.com/c/${g.shortLink}`, name: "Gêmeo em Tarefas (trabalho do canteiro)" });
    await POST(`/cards/${card.id}/actions/comments`, { text: `🔗 Esta tarefa está sendo trabalhada no canteiro pelo cartão gêmeo em ${tarefas.name}: https://trello.com/c/${g.shortLink}` });
    criado = true;
  }
  const g2 = await GET(`/cards/${g.id}`, { fields: "name,idList,idBoard,url,shortLink,idLabels" });
  return { card: g2, criado, origem: shortUrl(card) };
}

// ---------- relatório diário ----------
if (cmd === "relatorio") {
  const iq = args.indexOf("--quadro"); const quadroNome = iq >= 0 ? args[iq + 1] : QUADRO_TAREFAS;
  const postar = args.includes("--trello");
  const livre = args.filter((a, i) => (iq < 0 || (i !== iq && i !== iq + 1)) && a !== "--trello"); // sem --quadro, iq = -1 descartava o 1º argumento (ontem virava hoje)
  const hojeSP = () => new Date(agora() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  let dia = livre[0] || "hoje";
  if (dia === "hoje") dia = hojeSP(); else if (dia === "ontem") dia = new Date(Date.parse(hojeSP() + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
  else if (/^\d{2}\/\d{2}(\/\d{4})?$/.test(dia)) { const [d, m, y] = dia.split("/"); dia = `${y ?? hojeSP().slice(0, 4)}-${m}-${d}`; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) falhar(`Dia inválido: ${dia}. Use hoje, ontem, DD/MM ou AAAA-MM-DD.`);
  const inicio = new Date(`${dia}T00:00:00-03:00`), fim = new Date(inicio.getTime() + 86400000);
  const q = await acharQuadro(quadroNome);
  const acoes = await GET(`/boards/${q.id}/actions`, { filter: "commentCard", limit: 1000, since: inicio.toISOString(), before: new Date(fim.getTime() + 86400000).toISOString(), memberCreator: "true", memberCreator_fields: "fullName,username", fields: "data,date" });
  const segs = (t) => { const m = t.match(/(?:(\d+)h )?(\d+)m/); return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 : 0; };
  const cartoes = new Map();
  for (const a of acoes.slice().reverse()) { // cronológico
    const t = a.data?.text ?? ""; const c = a.data?.card; if (!c) continue;
    const quem = a.memberCreator?.fullName ?? "?";
    let hora = new Date(a.date).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
    // encerrada sozinha (4 h sem prompt): vale no dia e na hora do último prompt, não no dia em que o comentário saiu
    const up = /encerrada sozinha/.test(t) ? t.match(/último prompt (\d{2})\/(\d{2}),? (\d{2}:\d{2})/) : null;
    if (up) { if (`${up[2]}-${up[1]}` !== dia.slice(5)) continue; hora = up[3]; }
    else if (new Date(a.date) >= fim) continue; // dia seguinte: só entra o encerramento sozinho de sessão deste dia
    const sess = t.match(/\(sessão ([0-9a-f]{8}|local)\)/)?.[1] ?? "?";
    const k = c.id; if (!cartoes.has(k)) cartoes.set(k, { nome: c.name, link: `https://trello.com/c/${c.shortLink}`, pessoas: new Set(), sessoes: new Map(), notas: [], falas: [], arquivos: new Set(), segundos: 0 });
    const r = cartoes.get(k); r.pessoas.add(quem);
    const S = (chave) => { if (!r.sessoes.has(chave)) r.sessoes.set(chave, { quem, inicio: null, fim: null, segundos: 0, parcial: 0 }); return r.sessoes.get(chave); };
    if (/Sessão iniciada/.test(t)) { const s = S(sess); s.inicio = hora; }
    else if (/Sessão encerrada/.test(t)) { const s = S(sess); s.fim = hora; const m = t.match(/Tempo trabalhado nesta sessão: \*\*([^*]+)\*\*/); s.segundos = m ? segs(m[1]) : 0; for (const f of t.matchAll(/^- `([^`]+)`/gm)) r.arquivos.add(f[1]); }
    else if (/^📝/.test(t)) { const m = t.match(/—\s*([\s\S]*?)(?:\n\n📁|$)/); { let tx = (m?.[1] ?? t).trim().split(/\n\s*\n/)[0].replace(/\s+/g, " "); if (tx.length > 300) tx = tx.slice(0, 297) + "…"; r.notas.push({ hora, quem, texto: tx }); } for (const f of t.matchAll(/`([^`]+)`/g)) if (/[./]/.test(f[1])) r.arquivos.add(f[1]); }
    else if (/^🔄/.test(t)) { const s = S(sess); const m = t.match(/⏱ ([0-9hm ]+) nesta sessão/); if (m) s.parcial = Math.max(s.parcial, segs(m[1])); const fala = t.match(/\n> ([\s\S]+)$/)?.[1]; if (fala) r.falas.push({ hora, texto: fala.replace(/\s+/g, " ").trim() }); for (const f of t.matchAll(/`([^`]+)`/g)) if (/[./]/.test(f[1])) r.arquivos.add(f[1]); }
  }
  // sessões ainda abertas nesta máquina: tempo parcial do estado local
  for (const f of (existsSync(PASTA) ? (await import("node:fs")).readdirSync(PASTA) : [])) {
    if (!f.endsWith(".json")) continue; let e; try { e = JSON.parse(readFileSync(join(PASTA, f), "utf8")); } catch { continue; }
    const r = cartoes.get(e.cardId); if (!r) continue; const chave = f.replace(".json", "").slice(0, 8);
    const s = r.sessoes.get(chave) ?? r.sessoes.get("?"); if (s && !s.fim) s.parcial = Math.max(s.parcial, segundosAgora(e));
  }
  let total = 0, linhas = []; const porPessoa = new Map();
  const tempoSessao = (s) => (s.fim ? s.segundos : s.parcial);
  const lista = [...cartoes.values()].map((r) => { r.segundos = 0; for (const s of r.sessoes.values()) { r.segundos += tempoSessao(s); porPessoa.set(s.quem, (porPessoa.get(s.quem) ?? 0) + tempoSessao(s)); } total += r.segundos; return r; }).sort((a, b) => b.segundos - a.segundos);
  const diaBR = dia.split("-").reverse().join("/");
  const horas = (seg) => (seg / 3600).toFixed(2).replace(".", ",") + " h";
  linhas.push(`# Acompanhamento e horas de trabalho — ${diaBR}`, "", `Quadro: ${q.name} · ${lista.length} tarefa(s) · ${porPessoa.size} pessoa(s) · total do dia: **${fmtTempo(total)}** (${horas(total)})`, "");
  linhas.push("## Horas por tarefa", "", "| Tarefa | Quem | Sessões | Tempo | Horas |", "|---|---|---|---|---|");
  for (const r of lista) { const ss = [...r.sessoes.values()]; const abertas = ss.filter((s) => !s.fim).length; linhas.push(`| ${r.nome.replace(/\|/g, "/")} | ${[...new Set(ss.map((s) => s.quem))].join(", ")} | ${ss.length}${abertas ? ` (${abertas} aberta)` : ""} | ${fmtTempo(r.segundos)} | ${horas(r.segundos)} |`); }
  linhas.push(`| **Total** | | | **${fmtTempo(total)}** | **${horas(total)}** |`, "");
  linhas.push("## Horas por pessoa", "", "| Pessoa | Tarefas | Tempo | Horas |", "|---|---|---|---|");
  for (const [quem, seg] of [...porPessoa.entries()].sort((a, b) => b[1] - a[1])) linhas.push(`| ${quem} | ${lista.filter((r) => [...r.sessoes.values()].some((s) => s.quem === quem)).length} | ${fmtTempo(seg)} | ${horas(seg)} |`);
  linhas.push("", "## O que foi feito em cada tarefa", "");
  for (const r of lista) {
    const ss = [...r.sessoes.values()]; const abertas = ss.filter((s) => !s.fim).length;
    linhas.push(`### ${r.nome} — ${fmtTempo(r.segundos)}${abertas ? ` (${abertas} sessão(ões) ainda aberta(s))` : ""}`, `${r.link}`);
    for (const s of ss) linhas.push(`- ${s.quem}: ${s.inicio ?? "(antes do dia)"} → ${s.fim ?? "em andamento"} · ${fmtTempo(tempoSessao(s))}`);
    if (r.notas.length) { linhas.push("", "O que foi feito:"); for (const n of r.notas) linhas.push(`- ${n.hora} ${n.texto}`); }
    else if (r.falas.length) { linhas.push("", "Resumo automático:"); for (const f of r.falas.slice(-3)) linhas.push(`- ${f.hora} ${f.texto.slice(0, 300)}`); }
    if (r.arquivos.size) linhas.push("", `Arquivos: ${[...r.arquivos].slice(0, 25).join(", ")}${r.arquivos.size > 25 ? ` … (+${r.arquivos.size - 25})` : ""}`);
    linhas.push("");
  }
  if (!lista.length) linhas.push("Nenhuma atividade do canteiro registrada neste dia.");
  const texto = linhas.join("\n");
  const pastaRel = join(PASTA, "relatorios"); mkdirSync(pastaRel, { recursive: true }); const arquivo = join(pastaRel, `${dia}.md`); writeFileSync(arquivo, texto);
  let postado = null;
  if (postar) {
    const cs = await cartoesDoQuadro(q); let rc = cs.find((c) => c.name === "📊 Relatórios diários do canteiro");
    if (!rc) { const ls = await GET(`/boards/${q.id}/lists`, { fields: "name" }); const l = ls.find((x) => /entrada/i.test(x.name)) ?? ls[0]; rc = await POST("/cards", { idList: l.id, name: "📊 Relatórios diários do canteiro", desc: "Um comentário por dia, gerado por /trello relatorio --trello." }); }
    await POST(`/cards/${rc.id}/actions/comments`, { text: texto.slice(0, 16000) }); postado = `https://trello.com/c/${rc.shortLink}`;
  }
  sair({ ok: true, dia, arquivo, postado, total, tarefas: lista.length, texto: texto + `\n\n_(salvo em ${arquivo}${postado ? `; postado em ${postado}` : ""})_` });
}

if (cmd === "quem") { const eu = await GET("/members/me", { fields: "username,fullName" }); sair({ ok: true, username: eu.username, nome: eu.fullName, texto: `${eu.fullName} (@${eu.username})` }); }
if (cmd === "quadros") {
  const bs = await GET("/members/me/boards", { fields: "name,url", filter: "open" });
  const ordem = (b) => (b.name === QUADRO_TAREFAS ? 0 : 1);
  const lista = bs.sort((a, b) => ordem(a) - ordem(b) || a.name.localeCompare(b.name)).map((b) => ({ id: b.id, nome: b.name, url: b.url }));
  sair({ ok: true, quadros: lista, texto: lista.map((b) => `${b.id}  ${b.nome}`).join("\n") });
}
if (cmd === "listar") {
  const iq = args.indexOf("--quadro"); const parte = iq >= 0 ? args[iq + 1] : QUADRO_TAREFAS;
  const q = await acharQuadro(parte);
  const ls = await GET(`/boards/${q.id}/lists`, { fields: "name" }); const cs = await cartoesDoQuadro(q);
  const listas = ls.filter((l) => !/realizado/i.test(l.name)).map((l) => ({ id: l.id, nome: l.name, cartoes: cs.filter((c) => c.idList === l.id).map((c) => ({ id: c.shortLink, nome: c.name, url: c.url })) }));
  sair({ ok: true, quadro: { id: q.id, nome: q.name, url: q.url }, listas, texto: `Quadro: ${q.name}\n` + listas.map((l) => `\n${l.nome}\n` + l.cartoes.map((c) => `  ${c.id}  ${c.nome}`).join("\n")).join("\n") });
}
if (cmd === "escolher") {
  if (lerEstado()) falhar(`Esta sessão já está ligada ao cartão "${lerEstado().cardName}". Encerre antes.`);
  const chave = args.join(" ").trim(); if (!chave) falhar("Informe o id, o link ou parte do nome do cartão.");
  let card;
  const m = chave.match(/trello\.com\/c\/([A-Za-z0-9]+)/) || chave.match(/^([A-Za-z0-9]{8})$/);
  if (m) card = await GET(`/cards/${m[1]}`, { fields: "name,idList,idBoard,url,shortLink,idLabels" });
  else {
    const q = await acharQuadro(QUADRO_TAREFAS); const cs = (await cartoesDoQuadro(q)).filter((c) => c.name.toLowerCase().includes(chave.toLowerCase()));
    if (cs.length !== 1) falhar(cs.length ? `Mais de um cartão bate com "${chave}": ${cs.map((c) => `${c.shortLink} ${c.name}`).join(" | ")}` : `Nenhum cartão com "${chave}" em ${q.name}.`);
    card = { ...cs[0], idBoard: q.id };
  }
  const { card: alvo, criado, origem } = await gemeoEmTarefas(card);
  const [board, lista] = await Promise.all([GET(`/boards/${alvo.idBoard}`, { fields: "name" }), GET(`/lists/${alvo.idList}`, { fields: "name" })]);
  const etiq = await etiquetaSessao(alvo.idBoard);
  if (!(alvo.idLabels ?? []).includes(etiq.id)) await POST(`/cards/${alvo.id}/idLabels`, { value: etiq.id });
  let membroAdicionado = null, eu = null;
  try { eu = await GET("/members/me", { fields: "id,username,fullName" }); const atuais = await GET(`/cards/${alvo.id}/idMembers`); if (!(Array.isArray(atuais) ? atuais : []).includes(eu.id)) { await POST(`/cards/${alvo.id}/idMembers`, { value: eu.id }); membroAdicionado = eu.id; } } catch {}
  let listName = lista.name, movido = "";
  if (LISTAS_DE_PARTIDA.test(lista.name)) { const ls = await GET(`/boards/${alvo.idBoard}/lists`, { fields: "name" }); const dest = ls.find((l) => LISTA_ANDAMENTO.test(l.name)); if (dest) { await PUT(`/cards/${alvo.id}`, { idList: dest.id }); movido = ` (movido de "${lista.name}" para "${dest.name}")`; listName = dest.name; } }
  const totalRodape = lerTotalRodape(alvo.desc ?? (await GET(`/cards/${alvo.id}`, { fields: "desc" })).desc);
  const e = { totalRodape, cardId: alvo.id, cardName: alvo.name, cardUrl: alvo.url, boardName: board.name, listName, origemUrl: origem ?? null, inicio: agora(), ultimoEvento: agora(), segundos: 0, arquivos: {}, pendentes: [], notas: 0, ultimoComentario: agora(), membroAdicionado, membroId: eu?.id ?? null, somadoNoRodape: 0 };
  gravarEstado(e);
  await comentar(e, `🟢 **Sessão iniciada no canteiro (Claude Code)** ${marcaSessao()} — ${fmtHora()} · ${eu ? `${eu.fullName} (@${eu.username}) · ` : ""}projeto \`${basename(RAIZ)}\`${movido}${origem ? `\n🔗 Gêmeo de ${origem}` : ""}`);
  sair({ ok: true, cartao: alvo.name, url: alvo.url, movido: Boolean(movido), gemeo: Boolean(origem), gemeoCriado: criado, texto: `Ligado ao cartão: ${alvo.name}\n${alvo.url}${movido}${origem ? `\n(gêmeo em ${board.name} de ${origem})` : ""}` });
}

const e = lerEstado();
if (!e) falhar('Nenhuma tarefa ligada nesta sessão. Use "listar" e depois "escolher <cartão>".');
// (nota, atualização e encerramento NÃO marcam atividade: só o prompt conta — regra do Luan, 10/12/2026)

if (cmd === "nota") {
  const texto = args.join(" ").trim(); if (!texto) falhar("Informe o texto da nota.");
  const arquivos = await registrarArquivos(e);
  await comentar(e, `📝 ${fmtHora()} ${marcaSessao()} — ${texto}${arquivos.length ? `\n\n📁 Arquivos: ${arquivos.map((a) => `\`${a}\``).join(", ")}` : ""}`);
  e.ultimoComentario = agora(); e.notas = (e.notas ?? 0) + 1; await atualizarRodape(e); gravarEstado(e);
  sair({ ok: true, notas: e.notas, texto: "Nota registrada no cartão." });
}
if (cmd === "hook-batida") {
  const passou = (agora() - e.ultimoComentario) / 1000;
  if (e.pendentes.length || passou > 30 * 60) {
    const arquivos = await registrarArquivos(e);
    let fala = String(DADOS_HOOK.resposta ?? "").replace(/\s+/g, " ").trim(); if (fala.length > 600) fala = fala.slice(0, 597) + "…";
    await comentar(e, `🔄 ${fmtHora()} ${marcaSessao()} — atualização automática · ⏱ ${fmtTempo(segundosAgora(e))} nesta sessão${arquivos.length ? `\n\n📁 Arquivos: ${arquivos.map((a) => `\`${a}\``).join(", ")}` : ""}${fala ? `\n\n> ${fala}` : ""}`);
    e.ultimoComentario = agora(); await atualizarRodape(e);
  }
  gravarEstado(e); process.exit(0);
}
if (cmd === "encerrar" || cmd === "hook-fim") {
  const motivo = args.join(" ").trim() || (cmd === "hook-fim" ? "sessão do Claude Code encerrada" : "");
  const arquivos = await registrarArquivos(e);
  const todos = Object.entries(e.arquivos).sort((a, b) => b[1] - a[1]);
  await comentar(e, `⏹ **Sessão encerrada** ${marcaSessao()} — ${fmtHora()}${motivo ? ` · ${motivo}` : ""}\n\n⏱ Tempo trabalhado nesta sessão: **${fmtTempo(segundosAgora(e))}** (de ${fmtHora(e.inicio)} até agora, parado após 20 min sem prompt)\n\n` +
    (todos.length ? `📁 Arquivos mexidos (${todos.length}):\n${todos.slice(0, 40).map(([a, n]) => `- \`${a}\`${n > 1 ? ` ×${n}` : ""}`).join("\n")}${todos.length > 40 ? `\n- … e mais ${todos.length - 40}` : ""}` : "📁 Nenhum arquivo alterado nesta sessão."));
  await atualizarRodape(e, true);
  try {
    const abertas = await sessoesAbertas(e.cardId); abertas.delete(SESSAO_CURTA);
    if (!abertas.size) { const etiq = await etiquetaSessao((await GET(`/cards/${e.cardId}`, { fields: "idBoard" })).idBoard); await DELETE(`/cards/${e.cardId}/idLabels/${etiq.id}`); }
    const euAindaTrabalho = e.membroId && [...abertas.values()].includes(e.membroId);
    if (e.membroAdicionado && !euAindaTrabalho) await DELETE(`/cards/${e.cardId}/idMembers/${e.membroAdicionado}`);
  } catch {}
  unlinkSync(ESTADO);
  sair({ ok: true, segundos: Math.round(segundosAgora(e)), arquivos: todos.length, texto: `Sessão encerrada no cartão "${e.cardName}": ${fmtTempo(segundosAgora(e))} trabalhados, ${todos.length} arquivos.` });
}
falhar(`Comando desconhecido: ${cmd}`);
