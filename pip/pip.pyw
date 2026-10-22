"""Janela do PiP: uma sessao do Canteiro flutuando por cima de tudo.

Sem moldura, sempre no topo, compacta. Arrasta pela barra de cima e estica pela
alca do canto; quem faz as duas coisas e o proprio Windows, pela barra de titulo
que a janela nao tem. Quem chama e o canteiro (pip.js), com a URL da ponte.

Rodar na mao: pythonw pip.pyw <url>
"""
import ctypes
import sys
import time


def diga(*partes):
    """Vai para o log que o pip.js abre; a janela nao tem console."""
    print(*partes, file=sys.stderr, flush=True)

import webview

LARGURA, ALTURA = 420, 420
MINIMO = (280, 200)

u32, dwm = ctypes.windll.user32, ctypes.windll.dwmapi
u32.SetProcessDPIAware()

WM_NCLBUTTONDOWN = 0x00A1
HTCAPTION = 2
HTBOTTOMRIGHT = 17
HWND_TOPMOST, HWND_NOTOPMOST = -1, -2
SWP_NOMOVE_NOSIZE = 0x0002 | 0x0001

# Vidro: o acrilico do proprio Windows 11, nao foto da tela. Assim a janela
# continua aparecendo em gravacao e print, que o truque da foto apagaria.
DWMWA_TEMA_ESCURO = 20
DWMWA_CANTO = 33
DWMWA_FUNDO = 38
FUNDO_ACRILICO = 3


class MARGENS(ctypes.Structure):
    _fields_ = [("esq", ctypes.c_int), ("dir", ctypes.c_int),
                ("topo", ctypes.c_int), ("base", ctypes.c_int)]


def atributo(h, chave, valor):
    v = ctypes.c_int(valor)
    return dwm.DwmSetWindowAttribute(h, chave, ctypes.byref(v), 4)


class Api:
    # Atencao: todo atributo aqui precisa de underscore. Sem ele o pywebview
    # tenta expor o campo para o JavaScript, entra na janela nativa e gira
    # em DefaultFont.FontFamily.GenericSansSerif... ate a janela travar.
    def __init__(self):
        self._hwnd = None
        self._janela = None
        self._no_topo = True

    def _puxar(self, canto):
        """Entrega o mouse para o Windows como se fosse a barra de titulo.

        Tem que rodar na thread dona da janela: a chamada do JavaScript cai
        numa thread de trabalho, e de la o ReleaseCapture solta a captura
        errada e o Windows larga o arraste na hora.
        """
        if not self._hwnd:
            return False
        from System import Action

        def no_dono():
            u32.ReleaseCapture()
            u32.SendMessageW(ctypes.c_void_p(self._hwnd), WM_NCLBUTTONDOWN, canto, 0)

        self._janela.native.Invoke(Action(no_dono))
        return True

    def arrastar(self):
        return self._puxar(HTCAPTION)

    def esticar(self):
        return self._puxar(HTBOTTOMRIGHT)

    def topo(self):
        self._no_topo = not self._no_topo
        alvo = HWND_TOPMOST if self._no_topo else HWND_NOTOPMOST
        u32.SetWindowPos(ctypes.c_void_p(self._hwnd), ctypes.c_void_p(alvo),
                         0, 0, 0, 0, SWP_NOMOVE_NOSIZE)
        return self._no_topo

    def sair(self):
        self._janela.destroy()


def preparar(hwnd, escuro):
    """Vidro acrilico, canto arredondado, fora da barra de tarefas, no topo."""
    h = ctypes.c_void_p(hwnd)
    atributo(h, DWMWA_CANTO, 2)  # DWMWCP_ROUND
    atributo(h, DWMWA_TEMA_ESCURO, 1 if escuro else 0)
    erro = atributo(h, DWMWA_FUNDO, FUNDO_ACRILICO)
    if erro:
        diga('sem acrilico (DwmSetWindowAttribute devolveu', erro, ')')
    # sem estender a moldura, o acrilico nao alcanca a area de conteudo
    m = MARGENS(-1, -1, -1, -1)
    dwm.DwmExtendFrameIntoClientArea(h, ctypes.byref(m))
    estilo = u32.GetWindowLongW(h, -20)
    u32.SetWindowLongW(h, -20, (estilo | 0x80) & ~0x40000)  # TOOLWINDOW, sem APPWINDOW
    u32.SetWindowPos(h, ctypes.c_void_p(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE_NOSIZE)


def tema_escuro():
    """O mesmo tema que o Windows usa nos aplicativos."""
    try:
        import winreg
        chave = winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                               r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        return not winreg.QueryValueEx(chave, "AppsUseLightTheme")[0]
    except OSError:
        return False


def iniciar(janela, api):
    from System import Action
    from System.Drawing import Color
    janela.events.shown.wait(15)
    while janela.native is None:
        time.sleep(0.05)   # sem a pausa isto come um nucleo inteiro
    form = janela.native

    # Preto puro na janela e o que o acrilico substitui por vidro; a chave de
    # transparencia precisa ficar vazia, senao a janela fica atravessavel.
    def base():
        form.TransparencyKey = Color.Empty
        form.BackColor = Color.Black
        for c in form.Controls:
            c.BackColor = Color.Black
    form.Invoke(Action(base))

    api._hwnd = form.Handle.ToInt64()
    preparar(api._hwnd, tema_escuro())
    diga('janela pronta, hwnd', api._hwnd)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("falta a url da ponte")
    api = Api()
    # canto de baixo a direita da tela, longe da gaveta da esquerda
    x = u32.GetSystemMetrics(0) - LARGURA - 40
    y = u32.GetSystemMetrics(1) - ALTURA - 90
    api._janela = webview.create_window(
        "Canteiro", sys.argv[1], js_api=api, width=LARGURA, height=ALTURA, x=x, y=y,
        frameless=True, easy_drag=False, on_top=True, resizable=True, min_size=MINIMO,
        transparent=True, background_color='#000000')
    webview.start(iniciar, (api._janela, api))
