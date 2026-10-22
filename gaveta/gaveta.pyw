"""Gaveta lateral do VS Code: encosta o mouse na borda direita e o VS Code desliza pra dentro.

Quem desliza e a janela do VS Code que ja esta aberta; ela volta pra fora quando o
mouse sai. O trilho de vidro fica sempre na borda, como no WhatsApp.
Vidro: o trilho fotografa a tela atras dele (sem aparecer na foto) e o CSS embaca.
Rodar: pythonw gaveta.pyw      Sair: clique direito no trilho.
"""
import base64, ctypes, ctypes.wintypes as w, io, json, pathlib, threading, time
import webview
from PIL import ImageGrab

AQUI = pathlib.Path(__file__).parent
CFG = AQUI / "config.json"
TRILHO = 34           # largura do trilho de vidro
ALTURA = 126          # altura do trilho
MARGEM = 40           # fundo a mais para o embacado nao escurecer nas bordas
PADRAO = {"lado": "esquerda", "largura": 0.55, "espera_abrir": 0.25, "espera_fechar": 0.6,
          "titulo": "Visual Studio Code"}

u32, dwm = ctypes.windll.user32, ctypes.windll.dwmapi
u32.SetProcessDPIAware()


def ler_cfg():
    try:
        return {**PADRAO, **json.loads(CFG.read_text(encoding="utf-8"))}
    except (OSError, ValueError):
        return dict(PADRAO)


def achar_janela(fim_do_titulo):
    """Primeira janela visivel cujo titulo termina assim. None se nao houver."""
    achada = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, w.HWND, w.LPARAM)
    def visitar(hwnd, _):
        if not u32.IsWindowVisible(hwnd):
            return True
        n = u32.GetWindowTextLengthW(hwnd)
        if n:
            buf = ctypes.create_unicode_buffer(n + 1)
            u32.GetWindowTextW(hwnd, buf, n + 1)
            if buf.value.endswith(fim_do_titulo):
                achada.append(hwnd)
                return False
        return True

    u32.EnumWindows(visitar, 0)
    return achada[0] if achada else None


def na_borda(x, y, tela_w, tela_h, esquerda):
    """O ponteiro conta como encostado: 3 px da borda, ou em cima do trilho."""
    na_faixa = abs(y - tela_h // 2) <= ALTURA // 2
    if esquerda:
        return x <= 2 or (x < TRILHO and na_faixa)
    return x >= tela_w - 3 or (x >= tela_w - TRILHO and na_faixa)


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


class Api:
    """O estado da gaveta. O trilho (HTML) so pergunta e manda abrir/fechar."""

    def __init__(self):
        self._cfg = ler_cfg()
        self._tela_w = u32.GetSystemMetrics(0)
        self._tela_h = u32.GetSystemMetrics(1)
        self._largura = max(360, int(self._tela_w * self._cfg["largura"]))
        self._esquerda = self._cfg["lado"] != "direita"
        # x do VS Code com a gaveta aberta e com ela recolhida (todo fora da tela)
        # colado na borda da tela: o trilho fica por cima da janela, nao do lado
        self._dentro = 0 if self._esquerda else self._tela_w - self._largura
        self._fora = -self._largura if self._esquerda else self._tela_w
        self._trilho_x = 0 if self._esquerda else self._tela_w - TRILHO
        self._janela = None            # a janela do trilho (pywebview)
        self._hwnd = None              # o trilho
        self._alvo = None              # o VS Code
        self._antes = None             # moldura original do VS Code, para devolver
        self._aberta = False
        self._preso = False
        self._x = self._fora            # x atual do VS Code
        self._mexeu = threading.Event()
        self._foto_ja = threading.Event()

    # ---------- chamadas do HTML ----------

    def pronto(self):
        for alvo in (self._vigiar, self._animar, self._fotografar):
            threading.Thread(target=alvo, daemon=True).start()

    def estado(self):
        return {"aberta": self._aberta, "preso": self._preso}

    def prender(self):
        self._preso = not self._preso
        if self._preso:
            self.abrir()
        return self._preso

    def abrir(self):
        if not self._pegar():
            return False
        self._aberta = True
        self._mexeu.set()
        self._foto_ja.set()
        return True

    def fechar(self):
        if self._preso:
            return False
        self._aberta = False
        self._mexeu.set()
        self._foto_ja.set()
        return True

    def recolher(self):
        self._preso = False
        return self.fechar()

    def sair(self):
        self._devolver()
        self._janela.destroy()

    # ---------- a janela do VS Code ----------

    def _pegar(self):
        """Acha o VS Code (uma vez) e guarda onde ele estava."""
        if self._alvo and u32.IsWindow(self._alvo):
            return True
        self._alvo = achar_janela(self._cfg["titulo"])
        if not self._alvo:
            self._antes = None
            return False
        u32.ShowWindow(self._alvo, 9)  # SW_RESTORE: minimizado nao desliza
        self._antes = moldura(self._alvo)
        return True

    def _devolver(self):
        if self._alvo and self._antes and u32.IsWindow(self._alvo):
            u32.SetWindowPos(self._alvo, None, *self._antes, 0x0004 | 0x0010)

    def _por(self, x):
        self._x = x
        if self._alvo and u32.IsWindow(self._alvo):
            u32.SetWindowPos(self._alvo, None, x, 0, self._largura, self._tela_h, 0x0004 | 0x0010)

    def _animar(self):
        # ponytail: easing por polling a ~80 fps, igual ao widget de rede.
        while True:
            self._mexeu.wait()
            self._mexeu.clear()
            fim = self._dentro if self._aberta else self._fora
            while self._x != fim:
                self._por(passo(self._x, fim))
                time.sleep(0.012)
            if self._aberta and self._alvo:
                u32.SetForegroundWindow(self._alvo)

    # ---------- o mouse ----------

    def _vigiar(self):
        """Encostou na borda -> abre; saiu da gaveta -> recolhe. Pelo Windows, nao pelo HTML."""
        pt = w.POINT()
        desde_fora = None
        desde_borda = None
        while True:
            time.sleep(0.05)
            u32.GetCursorPos(ctypes.byref(pt))
            encostou = na_borda(pt.x, pt.y, self._tela_w, self._tela_h, self._esquerda)
            if not self._aberta:
                desde_fora = None
                if not encostou:
                    desde_borda = None
                    continue
                desde_borda = desde_borda or time.monotonic()
                if time.monotonic() - desde_borda >= self._cfg["espera_abrir"]:
                    desde_borda = None
                    self.abrir()
                continue
            desde_borda = None
            sobre = pt.x <= self._x + self._largura if self._esquerda else pt.x >= self._x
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
        y0 = (self._tela_h - ALTURA) // 2
        while True:
            try:
                img = ImageGrab.grab(bbox=(x0, max(0, y0 - MARGEM), x1, min(self._tela_h, y0 + ALTURA + MARGEM)))
                img = img.resize((max(1, img.width // 2), max(1, img.height // 2)))  # o blur esconde a meia resolucao
                buf = io.BytesIO()
                img.save(buf, "JPEG", quality=70)
                dado = base64.b64encode(buf.getvalue()).decode()
                esq = x0 - self._trilho_x
                self._janela.evaluate_js(f"fundo('data:image/jpeg;base64,{dado}', {esq}, {x1 - x0}, {-MARGEM})")
            except Exception:
                pass
            self._foto_ja.wait(2.0)
            self._foto_ja.clear()


def preparar(hwnd):
    """Sem canto do DWM, fora da barra de tarefas, sem roubar foco, fora das fotos de tela."""
    h = ctypes.c_void_p(hwnd)
    v = ctypes.c_int(1)
    dwm.DwmSetWindowAttribute(h, 33, ctypes.byref(v), 4)  # DWMWCP_DONOTROUND
    estilo = u32.GetWindowLongW(h, -20)
    u32.SetWindowLongW(h, -20, (estilo | 0x80 | 0x08000000) & ~0x40000)  # TOOLWINDOW|NOACTIVATE, sem APPWINDOW
    u32.SetWindowDisplayAffinity(h, 0x11)  # a foto do fundo nao pega o proprio trilho
    gdi = ctypes.windll.gdi32  # canto arredondado so do lado de dentro da tela
    u32.SetWindowRgn(h, gdi.CreateRoundRectRgn(0, 0, TRILHO + 1, ALTURA + 1, 18, 18), True)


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
    preparar(api._hwnd)
    janela.evaluate_js("lado('%s')" % ("esquerda" if api._esquerda else "direita"))
    u32.SetWindowPos(ctypes.c_void_p(api._hwnd), ctypes.c_void_p(-1),  # HWND_TOPMOST
                     api._trilho_x, (api._tela_h - ALTURA) // 2, TRILHO, ALTURA, 0x0010)


def so_uma():
    """Segunda copia sai calada: o VS Code pode mandar abrir com a gaveta ja viva."""
    ctypes.windll.kernel32.CreateMutexW(None, False, "Local\CanteiroGaveta")
    return ctypes.GetLastError() != 183  # ERROR_ALREADY_EXISTS


if __name__ == "__main__":
    if not so_uma():
        raise SystemExit(0)
    api = Api()
    api._janela = webview.create_window(
        "Gaveta do VS Code", str(AQUI / "trilho.html"), js_api=api,
        width=TRILHO, height=ALTURA, x=0, y=0, frameless=True, transparent=True,
        on_top=True, focus=False, easy_drag=False, resizable=False, min_size=(20, 20))
    webview.start(iniciar, (api._janela, api))
    api._devolver()
