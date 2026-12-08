"""Checagem do que pode quebrar calado: a animacao e o config dos alvos.
Rodar: python teste.py
"""
import pathlib
from importlib.machinery import SourceFileLoader

# .pyw nao e importavel pelo nome; carrega pelo caminho
g = SourceFileLoader("gaveta", str(pathlib.Path(__file__).with_name("gaveta.pyw"))).load_module()

W = 1920

# o trilho cresce um botao por alvo
assert g.altura(1) == 126 and g.altura(2) == 158

# o config.json tem nome e um jeito de achar a janela em cada alvo
for a in g.ler_cfg()["alvos"]:
    assert a["nome"] and (a.get("titulo") or a.get("comeco")), a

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

# tamanho ajustado na mao fica por alvo; sem ajuste, o padrao
api = g.Api()
api._alvos = [{"nome": "a", "titulo": "t"}, {"nome": "b", "titulo": "t", "y": 100, "w": 800, "h": 600}]
assert api._geo(1) == (100, 800, 600) and api._geo(None) == (0, api._largura, api._tela_h)
# tamanho gravado de janela minimizada (y=-32000) cai no padrao, nunca joga a janela pra fora da tela
api._alvos.append({"nome": "c", "titulo": "t", "y": -32000, "w": 616, "h": 508})
assert api._geo(2) == (0, api._largura, api._tela_h)
assert (api._dentro(1), api._fora(1)) == ((0, -800) if api._esquerda else (api._tela_w - 800, api._tela_w))

# tela dividida: os dois cabem no bloco, esquerda na fatia e direita no resto, sem buraco nem sobra
api._alvos, api._par = [{"nome": "VS Code"}, {"nome": "Ferdium"}], [1, 0]
api._cfg["divisao"] = {"esquerda": "Ferdium", "direita": "VS Code", "largura": 1.0, "fatia": 0.35}
(e, ex, el), (d, dx, dl) = api._pecas(g.DIV)
assert (e, d, ex) == (1, 0, 0) and dx == el and el + dl == api._bloco(g.DIV)[1] == api._tela_w
assert api._dentro(g.DIV) == 0 and api._fora(g.DIV) == (-api._tela_w if api._esquerda else api._tela_w)
assert api._pecas(0) == [(0, 0, api._largura)]

# o ajuste do usuario vai para fora da extensao: atualizar o Canteiro nao pode apagar o tamanho
import tempfile
g.MEU = pathlib.Path(tempfile.mkdtemp()) / "CanteiroGaveta" / "config.json"
antes = g.CFG.read_text(encoding="utf-8")
g.gravar(centro=0.3)
assert g.CFG.read_text(encoding="utf-8") == antes, "gravou no config da extensao"
assert g.ler_cfg()["centro"] == 0.3 and g.ler_cfg()["alvos"], "perdeu o ajuste ou os alvos"

print("ok")
