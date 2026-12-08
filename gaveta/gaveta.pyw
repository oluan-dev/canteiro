"""Gaveta lateral: clica no icone do trilho e a janela daquele programa desliza pra dentro.

Um trilho, varios programas (VS Code, Ferdium...): cada um e um icone. Quem desliza e a
janela que ja esta aberta; ela volta pra fora quando o mouse sai, na seta ou clicando
no mesmo icone. O trilho de vidro fica sempre na borda e arrasta pra cima/baixo.
Vidro: o trilho fotografa a tela atras dele (sem aparecer na foto) e o CSS embaca.
Rodar: pythonw gaveta.pyw      Sair: Shift + clique direito no trilho.
"""
import base64, ctypes, ctypes.wintypes as w, io, json, os, pathlib, subprocess, threading, time
import webview
from PIL import ImageGrab

AQUI = pathlib.Path(__file__).parent
CFG = AQUI / "config.json"   # o que vem com a extensao; cada atualizacao do Canteiro troca este
# o que o usuario ajustou (tamanho, posicao do trilho) mora fora da extensao, senao a atualizacao apaga
MEU = pathlib.Path(os.environ.get("LOCALAPPDATA", AQUI)) / "CanteiroGaveta" / "config.json"
TRILHO = 34           # largura do trilho de vidro
MARGEM = 40           # fundo a mais para o embacado nao escurecer nas bordas
# cada alvo: nome, titulo (fim do titulo da janela) ou comeco, programa (exe aberto quando a
# janela nao existe, ex.: na bandeja) e icone (path svg 24x24; vazio = o do VS Code)
# divisao: o botao de tela dividida abre dois alvos lado a lado, na altura toda;
# largura = fracao da tela que os dois ocupam juntos, fatia = quanto dela fica com o da esquerda
PADRAO = {"lado": "esquerda", "largura": 0.55, "espera_fechar": 0.6, "centro": 0.5,
          "alvos": [{"nome": "VS Code", "titulo": "Visual Studio Code"}],
          "divisao": {"esquerda": "Ferdium", "direita": "VS Code", "largura": 1.0, "fatia": 0.35}}
DIV = -2              # "indice" da tela dividida (-1 = gaveta fechada, no HTML)

u32, dwm = ctypes.windll.user32, ctypes.windll.dwmapi
u32.SetProcessDPIAware()


def ler_cfg():
    try:
        return {**PADRAO, **json.loads((MEU if MEU.exists() else CFG).read_text(encoding="utf-8"))}
    except (OSError, ValueError):
        return dict(PADRAO)


def gravar(**campos):
    """Grava so esses campos no config do usuario, sem despejar os padroes no arquivo."""
    try:
        base = MEU if MEU.exists() else CFG
        dado = json.loads(base.read_text(encoding="utf-8")) if base.exists() else {}
        MEU.parent.mkdir(parents=True, exist_ok=True)
        MEU.write_text(json.dumps({**dado, **campos}, ensure_ascii=False, indent=2), encoding="utf-8")
    except (OSError, ValueError):
        pass


def altura(n_alvos):
    """Punho + um botao por alvo + pino + seta."""
    return 126 + 32 * (n_alvos - 1)


def achar_janela(fim_do_titulo, comeco=""):
    """Primeira janela visivel cujo titulo termina (ou comeca) assim. None se nao houver."""
    achada = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, w.HWND, w.LPARAM)
    def visitar(hwnd, _):
        if not u32.IsWindowVisible(hwnd):
            return True
        n = u32.GetWindowTextLengthW(hwnd)
        if n:
            buf = ctypes.create_unicode_buffer(n + 1)
            u32.GetWindowTextW(hwnd, buf, n + 1)
            if (fim_do_titulo and buf.value.endswith(fim_do_titulo)) or (comeco and buf.value.startswith(comeco)):
                achada.append(hwnd)
                return False
        return True

    u32.EnumWindows(visitar, 0)
    return achada[0] if achada else None


def passo(atual, fim):
    """Um quadro da animacao: 30% do que falta, nunca parado, nunca passando do fim."""
    d = fim - atual
    if abs(d) <= 6:
        return fim
    return atual + (int(d * 0.3) or (1 if d > 0 else -1))


def moldura(hwnd):
    r = w.RECT()
    u32.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def bordas(hwnd):
    """Borda invisivel de redimensionar (esq, topo, dir, baixo): o GetWindowRect conta, a tela nao mostra."""
    r, e = w.RECT(), w.RECT()
    u32.GetWindowRect(hwnd, ctypes.byref(r))
    if dwm.DwmGetWindowAttribute(hwnd, 9, ctypes.byref(e), 16):  # DWMWA_EXTENDED_FRAME_BOUNDS
        return 0, 0, 0, 0
    return e.left - r.left, e.top - r.top, r.right - e.right, r.bottom - e.bottom


class Api:
    """O estado da gaveta. O trilho (HTML) so manda abrir/fechar/arrastar."""

    def __init__(self):
        self._cfg = ler_cfg()
        self._alvos = self._cfg["alvos"]
        nomes = [a["nome"] for a in self._alvos]
        d = self._cfg["divisao"]
        self._par = ([nomes.index(d["esquerda"]), nomes.index(d["direita"])]
                     if d["esquerda"] in nomes and d["direita"] in nomes else None)
        self._altura = altura(len(self._alvos) + bool(self._par))  # + o botao da tela dividida
        self._tela_w = u32.GetSystemMetrics(0)
        self._tela_h = u32.GetSystemMetrics(1)
        self._largura = max(360, int(self._tela_w * self._cfg["largura"]))  # padrao; cada alvo guarda o seu (w)
        self._esquerda = self._cfg["lado"] != "direita"
        self._trilho_x = 0 if self._esquerda else self._tela_w - TRILHO
        self._trilho_y = min(max(0, int(self._tela_h * self._cfg["centro"]) - self._altura // 2),
                             self._tela_h - self._altura)
        self._janela = None            # a janela do trilho (pywebview)
        self._hwnd = None              # o trilho
        self._achadas = {}             # indice do alvo -> (hwnd, moldura original, para devolver)
        self._bordas = {}              # hwnd -> borda invisivel, medida uma vez
        self._atual = None             # indice do alvo na gaveta
        self._alvo = None              # hwnd do alvo na gaveta
        self._aberta = False
        self._preso = False
        self._x = self._fora(0)         # x atual do alvo
        self._mexeu = threading.Event()
        self._foto_ja = threading.Event()
        self._arrastando = False

    # ---------- chamadas do HTML ----------

    def pronto(self):
        for alvo in (self._vigiar, self._animar, self._fotografar):
            threading.Thread(target=alvo, daemon=True).start()

    def abrir(self, i=0):
        """Clique no icone: abre aquele alvo; no que ja esta aberto, recolhe."""
        if self._aberta and self._atual == i:
            return self.recolher()
        if i == DIV and not self._par:
            return False
        novos = [self._pegar(j) for j, _, _ in self._pecas(i)]
        if not all(novos):
            return False
        for h in novos:  # medida com a janela ja restaurada; minimizada o DWM mente
            self._bordas.setdefault(h, bordas(h))
        for h in self._na_gaveta():  # quem estava e nao fica: para fora da tela
            if h not in novos and u32.IsWindow(h):
                l = moldura(h)[2]
                u32.SetWindowPos(h, None, -l if self._esquerda else self._tela_w, 0, 0, 0, 0x0001 | 0x0004 | 0x0010)
        if self._atual != i:  # antes de trocar o alvo: _vigiar nao pode ver o novo "ja dentro"
            self._x = self._fora(i)
        self._alvo, self._atual, self._aberta = novos[-1], i, True
        self._mudou()
        return True

    def fechar(self):
        if self._preso:
            return False
        self._aberta = False
        self._mudou()
        return True

    def recolher(self):
        self._preso = False
        return self.fechar()

    def prender(self):
        self._preso = not self._preso
        if self._preso and not self._aberta:
            self.abrir(self._atual or 0)
        return self._preso

    def arrastar(self):
        """Segurou o trilho fora dos botoes: ele segue o mouse na vertical enquanto o botao estiver apertado."""
        if not self._arrastando:
            self._arrastando = True
            threading.Thread(target=self._arrastar, daemon=True).start()

    def sair(self):
        self._devolver()
        self._janela.destroy()

    def _mudou(self):
        self._mexeu.set()
        self._foto_ja.set()
        self._janela.evaluate_js(f"ativo({self._atual if self._aberta else -1})")

    def _arrastar(self):
        pt = w.POINT()
        u32.GetCursorPos(ctypes.byref(pt))
        dy = pt.y - self._trilho_y
        while u32.GetAsyncKeyState(0x01) & 0x8000:  # VK_LBUTTON
            u32.GetCursorPos(ctypes.byref(pt))
            y = min(max(0, pt.y - dy), self._tela_h - self._altura)
            if y != self._trilho_y:
                self._trilho_y = y
                u32.SetWindowPos(ctypes.c_void_p(self._hwnd), None, self._trilho_x, y, 0, 0,
                                 0x0001 | 0x0004 | 0x0010)  # NOSIZE|NOZORDER|NOACTIVATE
            time.sleep(0.01)
        gravar(centro=round((self._trilho_y + self._altura // 2) / self._tela_h, 4))
        self._arrastando = False
        self._foto_ja.set()

    # ---------- as janelas dos alvos ----------

    def _geo(self, i):
        """(y, largura, altura) do alvo na gaveta: o que o usuario ajustou na mao, ou o padrao."""
        a = self._alvos[i or 0]
        y, l, h = a.get("y", 0), a.get("w", self._largura), a.get("h", self._tela_h)
        if not (0 <= y and 200 <= l <= self._tela_w and 100 <= h and y + h <= self._tela_h + 16):
            return 0, self._largura, self._tela_h  # tamanho gravado fora da tela (ex.: minimizada, y=-32000)
        return y, l, h

    def _bloco(self, i):
        """(y, largura, altura) do que desliza junto: um alvo, ou os dois da tela dividida."""
        if i != DIV:
            return self._geo(i)
        d = self._cfg["divisao"]
        return 0, int(self._tela_w * min(1.0, d["largura"])), self._tela_h

    def _pecas(self, i):
        """[(alvo, x dentro do bloco, largura)]: o da esquerda na fatia, o da direita no resto."""
        if i != DIV:
            return [(i or 0, 0, self._geo(i)[1])]
        total = self._bloco(DIV)[1]
        f = int(total * self._cfg["divisao"]["fatia"])
        return [(self._par[0], 0, f), (self._par[1], f, total - f)]

    def _na_gaveta(self):
        if self._atual is None or not self._alvo:
            return []
        return [self._achadas[j][0] for j, _, _ in self._pecas(self._atual) if j in self._achadas]

    # x do bloco com a gaveta aberta e com ela recolhida (todo fora da tela)
    # colado na borda da tela: o trilho fica por cima da janela, nao do lado
    def _dentro(self, i):
        return 0 if self._esquerda else self._tela_w - self._bloco(i)[1]

    def _fora(self, i):
        return -self._bloco(i)[1] if self._esquerda else self._tela_w

    def _guardar_tamanho(self):
        """Gaveta parada e aberta, e o usuario esticou a janela: esse vira o tamanho dela."""
        h = self._alvo
        if (self._atual == DIV or not h or not u32.IsWindow(h) or not u32.IsWindowVisible(h) or u32.IsIconic(h)
                or u32.IsZoomed(h) or u32.GetAsyncKeyState(0x01) & 0x8000):
            return  # minimizada (y=-32000), na bandeja, maximizada ou ainda segurando a borda
        _, y, l, a = moldura(h)
        if (l, a) == self._geo(self._atual)[1:]:
            return  # so mudou de lugar (arrastou pela barra): nao e tamanho
        if y < 0 or y + 100 > self._tela_h:
            return  # fora da tela: nao e ajuste do usuario
        self._alvos[self._atual].update(y=y, w=l, h=a)
        gravar(alvos=self._alvos)
        self._por(self._dentro(self._atual))  # volta a colar na borda com o tamanho novo

    def _pegar(self, i):
        """Acha a janela do alvo (uma vez) e guarda onde ela estava. Sumiu e tem programa: abre ele."""
        h = self._achadas.get(i, (None, None))[0]
        if h and u32.IsWindow(h) and u32.IsWindowVisible(h):
            if u32.IsIconic(h):  # minimizaram depois: janela minimizada desliza invisivel
                u32.ShowWindow(h, 9)
            return h
        a = self._alvos[i]
        h = achar_janela(a.get("titulo", ""), a.get("comeco", ""))
        if not h and a.get("programa"):
            subprocess.Popen([a["programa"]])  # na bandeja: a instancia que ja roda mostra a janela
            for _ in range(60):
                time.sleep(0.25)
                h = achar_janela(a.get("titulo", ""), a.get("comeco", ""))
                if h:
                    break
        if not h:
            return None
        u32.ShowWindow(h, 9)  # SW_RESTORE: minimizado nao desliza
        self._achadas[i] = (h, moldura(h))
        return h

    def _devolver(self):
        for h, antes in self._achadas.values():
            if u32.IsWindow(h):
                u32.SetWindowPos(h, None, *antes, 0x0004 | 0x0010)

    def _por(self, x):
        self._x = x
        if self._atual is None:
            return
        y, _, a = self._bloco(self._atual)
        for j, dx, l in self._pecas(self._atual):
            h = self._achadas.get(j, (None,))[0]
            if h and u32.IsWindow(h):
                # tela dividida: compensa a borda invisivel (7 px de cada lado), senao fica um vao entre os dois.
                # So nela: na gaveta simples o _guardar_tamanho leria a largura maior e gravaria crescendo.
                be, bt, bd, bb = self._bordas.get(h, (0, 0, 0, 0)) if self._atual == DIV else (0, 0, 0, 0)
                u32.SetWindowPos(h, None, x + dx - be, y - bt, l + be + bd, a + bt + bb, 0x0004 | 0x0010)

    def _animar(self):
        # ponytail: easing por polling a ~80 fps, igual ao widget de rede.
        while True:
            self._mexeu.wait()
            self._mexeu.clear()
            fim = self._dentro(self._atual) if self._aberta else self._fora(self._atual)
            if self._aberta:  # tela dividida: os dois por cima das outras janelas, nao so o do foco
                for h in self._na_gaveta()[:-1]:
                    u32.SetWindowPos(h, None, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010)  # HWND_TOP
            while self._x != fim:
                self._por(passo(self._x, fim))
                time.sleep(0.012)
            if self._aberta and self._alvo:
                u32.SetForegroundWindow(self._alvo)
                no_topo(self._hwnd)

    # ---------- o mouse ----------

    def _vigiar(self):
        """Saiu da gaveta -> recolhe. Abrir e so pelo clique no icone."""
        pt = w.POINT()
        desde_fora = None
        while True:
            time.sleep(0.05)
            if not self._aberta or self._arrastando:
                desde_fora = None
                continue
            if self._x == self._dentro(self._atual):
                self._guardar_tamanho()
            if u32.GetAsyncKeyState(0x01) & 0x8000:  # segurando a borda: esticar passa da largura velha
                desde_fora = None
                continue
            u32.GetCursorPos(ctypes.byref(pt))
            sobre = pt.x <= self._x + self._bloco(self._atual)[1] if self._esquerda else pt.x >= self._x
            if sobre:  # ainda sobre a gaveta ou o trilho
                desde_fora = None
                continue
            desde_fora = desde_fora or time.monotonic()
            if time.monotonic() - desde_fora >= self._cfg["espera_fechar"]:
                desde_fora = None
                self.fechar()

    # ---------- o vidro ----------

    def _fotografar(self):
        x0 = max(0, self._trilho_x - MARGEM)
        x1 = min(self._tela_w, self._trilho_x + TRILHO + MARGEM)
        while True:
            y0 = self._trilho_y  # o trilho pode ter sido arrastado
            topo = max(0, y0 - MARGEM)
            try:
                img = ImageGrab.grab(bbox=(x0, topo, x1, min(self._tela_h, y0 + self._altura + MARGEM)))
                img = img.resize((max(1, img.width // 2), max(1, img.height // 2)))  # o blur esconde a meia resolucao
                buf = io.BytesIO()
                img.save(buf, "JPEG", quality=70)
                dado = base64.b64encode(buf.getvalue()).decode()
                esq = x0 - self._trilho_x
                self._janela.evaluate_js(f"fundo('data:image/jpeg;base64,{dado}', {esq}, {x1 - x0}, {topo - y0})")
            except Exception:
                pass
            no_topo(self._hwnd)  # o Windows derruba o topmost: fullscreen, outro topmost, troca de foco
            self._foto_ja.wait(2.0)
            self._foto_ja.clear()


def no_topo(hwnd):
    """Reafirma HWND_TOPMOST sem mexer em posicao, tamanho nem foco."""
    if hwnd:
        u32.SetWindowPos(ctypes.c_void_p(hwnd), ctypes.c_void_p(-1), 0, 0, 0, 0,
                         0x0001 | 0x0002 | 0x0010)  # NOSIZE|NOMOVE|NOACTIVATE


def preparar(hwnd, alt):
    """Sem canto do DWM, fora da barra de tarefas, sem roubar foco, fora das fotos de tela."""
    h = ctypes.c_void_p(hwnd)
    v = ctypes.c_int(1)
    dwm.DwmSetWindowAttribute(h, 33, ctypes.byref(v), 4)  # DWMWCP_DONOTROUND
    estilo = u32.GetWindowLongW(h, -20)
    u32.SetWindowLongW(h, -20, (estilo | 0x80 | 0x08000000) & ~0x40000)  # TOOLWINDOW|NOACTIVATE, sem APPWINDOW
    u32.SetWindowDisplayAffinity(h, 0x11)  # a foto do fundo nao pega o proprio trilho
    gdi = ctypes.windll.gdi32  # canto arredondado so do lado de dentro da tela
    u32.SetWindowRgn(h, gdi.CreateRoundRectRgn(0, 0, TRILHO + 1, alt + 1, 18, 18), True)


def iniciar(janela, api):
    from System import Action
    from System.Drawing import Color
    janela.events.shown.wait(15)
    while janela.native is None:
        time.sleep(0.1)
    form = janela.native

    def preto():
        form.TransparencyKey = Color.Empty
        form.BackColor = Color.Black
        for c in form.Controls:
            c.BackColor = Color.Black
    form.Invoke(Action(preto))
    api._hwnd = form.Handle.ToInt64()
    preparar(api._hwnd, api._altura)
    janela.evaluate_js("lado('%s')" % ("esquerda" if api._esquerda else "direita"))
    janela.evaluate_js("alvos(%s)" % json.dumps([{"nome": a["nome"], "icone": a.get("icone", "")} for a in api._alvos]))
    if api._par:
        janela.evaluate_js("divisao(%s)" % json.dumps([api._alvos[j]["nome"] for j in api._par]))
    u32.SetWindowPos(ctypes.c_void_p(api._hwnd), ctypes.c_void_p(-1),  # HWND_TOPMOST
                     api._trilho_x, api._trilho_y, TRILHO, api._altura, 0x0010)


def so_uma():
    """Segunda copia sai calada: o VS Code pode mandar abrir com a gaveta ja viva."""
    ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\CanteiroGaveta")
    return ctypes.GetLastError() != 183  # ERROR_ALREADY_EXISTS


if __name__ == "__main__":
    if not so_uma():
        raise SystemExit(0)
    api = Api()
    api._janela = webview.create_window(
        "Gaveta lateral", str(AQUI / "trilho.html"), js_api=api,
        width=TRILHO, height=api._altura, x=0, y=0, frameless=True, transparent=True,
        on_top=True, focus=False, easy_drag=False, resizable=False, min_size=(20, 20))
    webview.start(iniciar, (api._janela, api))
    api._devolver()
