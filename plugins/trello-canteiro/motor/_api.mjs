// Acesso à API do Trello compartilhado pelos scripts desta pasta.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ENSAIO = process.argv.includes("--ensaio");

export function credenciais() {
  let key = process.env.TRELLO_KEY, token = process.env.TRELLO_TOKEN;
  if (!key || !token) {
    const arq = join(homedir(), ".trello-cli", "default", "config.json");
    if (existsSync(arq)) { const cfg = JSON.parse(readFileSync(arq, "utf8")); key ||= cfg.apiKey; token ||= cfg.token; }
  }
  if (!key || !token) { console.error("Faltam credenciais do Trello: trello auth:api-key / auth:token, ou TRELLO_KEY e TRELLO_TOKEN."); process.exit(2); }
  return { key, token };
}

const { key, token } = credenciais();
const API = "https://api.trello.com/1";

export async function chamar(metodo, caminho, params = {}) {
  const url = new URL(API + caminho);
  url.searchParams.set("key", key); url.searchParams.set("token", token);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  for (let tentativa = 1; tentativa <= 5; tentativa++) {
    const r = await fetch(url, { method: metodo });
    if (r.status === 429) { await new Promise((res) => setTimeout(res, 2000 * tentativa)); continue; }
    if (!r.ok) throw new Error(`${metodo} ${caminho} → ${r.status} ${await r.text()}`);
    const txt = await r.text(); return txt ? JSON.parse(txt) : null;
  }
  throw new Error(`${metodo} ${caminho}: limite de chamadas excedido`);
}
export const GET = (c, p) => chamar("GET", c, p);
export const POST = (c, p) => (ENSAIO ? (console.log("   (ensaio) POST", c, JSON.stringify(p).slice(0, 110)), { id: "ensaio" }) : chamar("POST", c, p));
export const PUT = (c, p) => (ENSAIO ? (console.log("   (ensaio) PUT", c), null) : chamar("PUT", c, p));

/** Garante quadro, listas (na ordem) e etiquetas; devolve ids. */
export async function garantirQuadro({ nome, descricao, cor, idOrganization, listas, etiquetas }) {
  const meus = await GET("/members/me/boards", { fields: "name,url", filter: "open" });
  let quadro = meus.find((b) => b.name === nome);
  if (!quadro) {
    quadro = await POST("/boards", { name: nome, desc: descricao, idOrganization, defaultLists: "false", defaultLabels: "false", prefs_permissionLevel: idOrganization ? "org" : "private", prefs_background: cor });
    console.log(`  quadro criado: ${quadro.url ?? "(ensaio)"}`);
  } else console.log(`  quadro já existe: ${quadro.url}`);
  if (quadro.id === "ensaio") return { quadro, listaId: {}, etiqId: {}, cartoes: [] };
  const lsEx = await GET(`/boards/${quadro.id}/lists`, { fields: "name,pos", filter: "open" });
  const listaId = {}; let pos = 1;
  for (const n of listas) {
    let l = lsEx.find((x) => x.name === n);
    if (!l) { l = await POST("/lists", { name: n, idBoard: quadro.id, pos: pos * 1000 }); console.log(`  lista criada: ${n}`); }
    else if (l.pos !== pos * 1000) await PUT(`/lists/${l.id}`, { pos: pos * 1000 });
    listaId[n] = l.id; pos++;
  }
  const etEx = await GET(`/boards/${quadro.id}/labels`, { fields: "name,color", limit: 200 });
  const etiqId = {};
  for (const e of etiquetas) {
    let l = etEx.find((x) => x.name === e.nome);
    if (!l) l = await POST("/labels", { name: e.nome, color: e.cor ?? "null", idBoard: quadro.id });
    etiqId[e.nome] = l.id;
  }
  const cartoes = await GET(`/boards/${quadro.id}/cards`, { fields: "name,idList,idLabels", filter: "open" });
  return { quadro, listaId, etiqId, cartoes };
}
