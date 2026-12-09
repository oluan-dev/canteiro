#!/usr/bin/env python3
# Barra de status do Claude Code: 5h, semana (+ quanto ESTA sessão pesa na semana) e contexto.
#
# A parte da sessão é calculada pelas transcrições desta máquina (~/.claude/projects/**/*.jsonl, subagentes incluídos):
# cada resposta do modelo tem os tokens usados; somamos um "peso" por resposta (tokens × preço relativo) dentro da
# janela semanal (os 7 dias que terminam em resets_at). Parte da sessão = peso da sessão ÷ peso de tudo × % semanal.
# Vale enquanto todo o uso da conta sair desta máquina. Cache incremental em ~/.claude/uso-semanal/cache.json.
import json, os, sys, time, glob
from datetime import datetime

PASTA = os.environ.get("USO_SEMANAL_PASTA") or os.path.expanduser("~/.claude/uso-semanal")
PROJETOS = os.environ.get("USO_SEMANAL_PROJETOS") or os.path.expanduser("~/.claude/projects")
CACHE = os.path.join(PASTA, "cache.json")
os.makedirs(PASTA, exist_ok=True)
SEMANA = 7 * 86400
HORA = 3600

def ler(p, padrao=None):
    try:
        with open(p) as f: return json.load(f)
    except Exception: return padrao
def gravar(p, o):
    try:
        with open(p + ".tmp", "w") as f: json.dump(o, f)
        os.replace(p + ".tmp", p)
    except Exception: pass

def fator_modelo(m):
    m = (m or "").lower()
    if "haiku" in m: return 0.07
    if "sonnet" in m: return 0.2
    return 1.0  # opus / fable / mythos
def peso(usage, modelo):
    u = usage or {}
    w = (u.get("input_tokens") or 0) * 15 + (u.get("cache_creation_input_tokens") or 0) * 18.75 + (u.get("cache_read_input_tokens") or 0) * 1.5 + (u.get("output_tokens") or 0) * 75
    return w / 1e6 * fator_modelo(modelo)
def hora_de(ts):
    try: return int(datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() // HORA * HORA)
    except Exception: return None

def atualizar_cache(agora, inicio_janela):
    cache = ler(CACHE, {}) or {}
    arquivos = glob.glob(os.path.join(PROJETOS, "*", "*.jsonl")) + glob.glob(os.path.join(PROJETOS, "*", "*", "subagents", "*.jsonl"))
    vivos = set()
    for cam in arquivos:
        try: st = os.stat(cam)
        except Exception: continue
        if agora - st.st_mtime > SEMANA + HORA and cam not in cache: continue
        vivos.add(cam)
        ent = cache.get(cam) or {"size": 0, "buckets": {}, "vistos": []}
        if st.st_size == ent["size"]: cache[cam] = ent; continue
        if st.st_size < ent["size"]: ent = {"size": 0, "buckets": {}, "vistos": []}
        vistos = set(ent["vistos"]); ordem = list(ent["vistos"])
        try:
            with open(cam, "rb") as f:
                f.seek(ent["size"]); resto = f.read()
            ent["size"] = ent["size"] + len(resto)
            for linha in resto.split(b"\n"):
                if b'"usage"' not in linha: continue
                try: d = json.loads(linha)
                except Exception: continue
                if d.get("type") != "assistant": continue
                m = d.get("message") or {}
                mid = m.get("id") or ""
                if mid and mid in vistos: continue
                if mid: vistos.add(mid); ordem.append(mid)
                h = hora_de(d.get("timestamp") or "")
                if h is None: continue
                ent["buckets"][str(h)] = ent["buckets"].get(str(h), 0.0) + peso(m.get("usage"), m.get("model"))
        except Exception: pass
        ent["vistos"] = ordem[-200:]
        cache[cam] = ent
    for cam in list(cache):
        if cam not in vivos: del cache[cam]; continue
        b = cache[cam]["buckets"]
        for h in [h for h in b if int(h) < inicio_janela - HORA]: del b[h]
    gravar(CACHE, cache)
    return cache

def soma(cache, inicio, fim, filtro=None):
    t = 0.0
    for cam, ent in cache.items():
        if filtro and not filtro(cam): continue
        for h, w in ent["buckets"].items():
            if inicio <= int(h) < fim: t += w
    return t

try:
    d = json.load(sys.stdin)
except Exception:
    print("Uso: aparece após a primeira resposta"); sys.exit(0)
gravar(os.path.join(PASTA, "ultimo.json"), d)

def cor(p): return "\033[31m" if p >= 80 else "\033[33m" if p >= 50 else "\033[32m"
def item(nome, p): return f"{nome} {cor(p)}{round(p)}%\033[0m"
def volta(janela, fmt):
    r = janela.get("resets_at")
    if not r: return ""
    try: return " (volta " + datetime.fromtimestamp(float(r)).strftime(fmt) + ")"
    except Exception: return ""

partes = []
rl = d.get("rate_limits") or {}
h5 = rl.get("five_hour") or {}
sem = rl.get("seven_day") or {}
if h5.get("used_percentage") is not None: partes.append(item("5h", h5["used_percentage"]) + volta(h5, "%H:%M"))

sessao_txt = ""
p = sem.get("used_percentage")
if p is not None:
    agora = time.time()
    fim = float(sem.get("resets_at") or agora + SEMANA)
    inicio = fim - SEMANA
    sid = d.get("session_id") or ""
    transcript = d.get("transcript_path") or ""
    try:
        cache = atualizar_cache(agora, inicio)
        pasta_sub = os.path.join(os.path.dirname(transcript), sid, "subagents") if transcript else ""
        minha = lambda cam: cam == transcript or (pasta_sub and cam.startswith(pasta_sub + os.sep))
        total = soma(cache, inicio, fim + HORA)
        meu = soma(cache, inicio, fim + HORA, minha)
        parte = meu / total * float(p) if total > 0 else 0.0
        txt = f"{parte:.4f}".replace(".", ",")
        if parte > 0 and txt == "0,0000": txt = "0,0001"
        sessao_txt = f" · esta sessão {txt}%"
    except Exception as e:
        sessao_txt = " · esta sessão: ?"
    partes.append(item("Semana", p) + volta(sem, "%d/%m %H:%M") + sessao_txt)
cw = (d.get("context_window") or {}).get("used_percentage")
if cw is not None: partes.append(item("Contexto", cw))
print("  ·  ".join(partes) if partes else "Uso: aparece após a primeira resposta")
