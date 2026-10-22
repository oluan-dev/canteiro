"""Checagem do que pode quebrar calado: o gatilho da borda e a animacao.
Rodar: python teste.py
"""
import importlib.util, pathlib
from importlib.machinery import SourceFileLoader

# .pyw nao e importavel pelo nome; carrega pelo caminho
g = SourceFileLoader("gaveta", str(pathlib.Path(__file__).with_name("gaveta.pyw"))).load_module()

W, H = 1920, 1080
meio = H // 2

# --- borda direita ---
D = dict(tela_w=W, tela_h=H, esquerda=False)
assert g.na_borda(W - 1, 10, **D)
assert g.na_borda(W - 3, H - 1, **D)
assert g.na_borda(W - 20, meio, **D)        # 4 px pra dentro: so na faixa do trilho
assert not g.na_borda(W - 20, 10, **D)
assert not g.na_borda(W - g.TRILHO - 1, meio, **D)
assert g.na_borda(W - 10, meio + g.ALTURA // 2, **D)
assert not g.na_borda(W - 10, meio + g.ALTURA // 2 + 1, **D)

# --- borda esquerda (o padrao) ---
E = dict(tela_w=W, tela_h=H, esquerda=True)
assert g.na_borda(0, 10, **E)
assert g.na_borda(2, H - 1, **E)
assert g.na_borda(20, meio, **E)
assert not g.na_borda(20, 10, **E)
assert not g.na_borda(g.TRILHO, meio, **E)
assert not g.na_borda(W - 1, meio, **E)     # a outra borda nao abre

# a animacao sempre anda e sempre chega, nos dois sentidos
dentro = W - g.TRILHO - 1000
for inicio, fim in ((W, dentro), (dentro, W)):
    x, voltas = inicio, 0
    while x != fim:
        novo = g.passo(x, fim)
        assert novo != x, "parou no meio do caminho"
        x, voltas = novo, voltas + 1
        assert voltas < 500, "nunca chega"
    assert x == fim

print("ok")
