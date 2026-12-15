#!/usr/bin/python3
"""Janela do PiP no Linux: uma sessao do Canteiro flutuando por cima de tudo.

Faz o papel do pip.pyw (Windows) e do pip.swift (Mac), so com o GTK e o WebKit
do sistema. Quem chama e o pip.js, com a URL da ponte.
Uso: pip.py <url da ponte> [deslocamento] [--foto arquivo.png]
"""
import base64
import json
import os
import pathlib
import sys
from urllib.parse import urlsplit

# No Wayland nenhum programa pode se por no topo sozinho; pelo XWayland pode.
os.environ.setdefault("GDK_BACKEND", "x11")
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("WebKit2", "4.1")
gi.require_version("JavaScriptCore", "4.1")
from gi.repository import Gdk, Gio, GLib, Gtk, JavaScriptCore, WebKit2  # noqa: E402

LARGURA, ALTURA = 460, 440
MINIMO = (280, 200)
BARRA, BOTOES, ALCA = 30, 126, 18    # medidas do media/pip.html
GUARDA = pathlib.Path(GLib.get_user_config_dir()) / "canteiro" / "pip.json"

PONTE = """
const ped = n => window.webkit.messageHandlers.pip.postMessage(n);
window.pywebview = { api: { arrastar() {}, esticar() {}, topo: () => ped('topo'),
  anexar: () => ped('anexar').then(JSON.parse), sair: () => ped('sair') } };
document.documentElement.classList.add('mac', 'linux');
"""


class Janela(Gtk.Window):
    def __init__(self, url, desloc, foto):
        super().__init__(title="Canteiro")
        self.url, self.foto = urlsplit(url), foto
        self.no_topo, self.gravando = True, 0
        Gtk.Settings.get_default().set_property("gtk-application-prefer-dark-theme", True)
        self.set_decorated(False)
        self.set_keep_above(True)
        self.set_skip_taskbar_hint(True)
        self.stick()
        self.set_size_request(*MINIMO)
        visual = self.get_screen().get_rgba_visual()
        if visual and self.get_screen().is_composited():
            self.set_visual(visual)
            self.set_app_paintable(True)     # sem o fundo do tema por baixo do vidro
        self.posicionar(desloc)

        ponte = WebKit2.UserContentManager()
        ponte.register_script_message_handler_with_reply("pip", None)
        ponte.connect("script-message-with-reply-received::pip", self.pedido)
        ponte.add_script(WebKit2.UserScript.new(
            PONTE, WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START, None, None))
        self.web = WebKit2.WebView(user_content_manager=ponte)
        self.web.set_background_color(Gdk.RGBA(0, 0, 0, 0))
        self.web.connect("button-press-event", self.mouse)
        self.web.connect("context-menu", lambda *_: True)
        self.web.connect("decide-policy", self.navegar)
        self.web.connect("load-failed", self.falhou)
        self.web.connect("load-changed", self.carregou)
        self.web.connect("web-process-terminated", lambda *_: sys.exit("o WebKit caiu"))
        self.add(self.web)
        self.connect("key-press-event", self.tecla)
        self.connect("configure-event", self.mexeu)
        self.connect("destroy", Gtk.main_quit)
        self.web.load_uri(url)
        self.show_all()
        self.present()
        self.web.grab_focus()

    # ---------- lugar e tamanho ----------

    def posicionar(self, desloc):
        tela = Gdk.Display.get_default()
        monitor = tela.get_primary_monitor() or tela.get_monitor(0)
        a = monitor.get_workarea()
        l, h = LARGURA, ALTURA
        x, y = a.x + a.width - l - 40, a.y + a.height - h - 40
        try:
            g = json.loads(GUARDA.read_text())
            gx, gy, gl, gh = (int(g[c]) for c in ("x", "y", "l", "h"))
            for i in range(tela.get_n_monitors()):    # o monitor pode ter sido desligado
                m = tela.get_monitor(i).get_workarea()
                if m.x <= gx + gl // 2 < m.x + m.width and m.y <= gy + gh // 2 < m.y + m.height:
                    x, y, l, h = gx, gy, max(gl, MINIMO[0]), max(gh, MINIMO[1])
                    break
        except (OSError, ValueError, KeyError, TypeError):
            pass
        self.set_default_size(l, h)
        self.move(max(a.x, x - desloc) if desloc else x, max(a.y, y - desloc) if desloc else y)

    def mexeu(self, *_):
        if self.gravando:
            GLib.source_remove(self.gravando)
        self.gravando = GLib.timeout_add(500, self.gravar)
        return False

    def gravar(self):
        self.gravando = 0
        if not self.foto:
            (x, y), (l, h) = self.get_position(), self.get_size()
            try:
                GUARDA.parent.mkdir(parents=True, exist_ok=True)
                GUARDA.write_text(json.dumps({"x": x, "y": y, "l": l, "h": h}))
            except OSError:
                pass
        return False

    def mouse(self, _, ev):
        """Barra e alca: quem arrasta e o gerenciador de janelas, e o clique nem chega na pagina."""
        if ev.button != 1 or ev.type != Gdk.EventType.BUTTON_PRESS:
            return False
        l, h = self.get_size()
        onde = (ev.button, int(ev.x_root), int(ev.y_root), ev.time)
        if ev.x > l - ALCA and ev.y > h - ALCA:
            self.begin_resize_drag(Gdk.WindowEdge.SOUTH_EAST, *onde)
            return True
        if ev.y < BARRA and ev.x < l - BOTOES:
            self.begin_move_drag(*onde)
            return True
        return False

    # ---------- copiar e colar ----------

    def js(self, codigo, depois=None, **valores):
        args = GLib.Variant("a{sv}", {k: GLib.Variant("s", v) for k, v in valores.items()})

        def fim(web, r):
            try:
                valor = web.call_async_javascript_function_finish(r)
            except GLib.Error as erro:
                print("pip:", erro.message, file=sys.stderr, flush=True)
                return
            if depois:
                depois(valor)
        self.web.call_async_javascript_function(codigo, -1, args, None, None, None, fim)

    def tecla(self, _, ev):
        mods = ev.state & Gtk.accelerator_get_default_mod_mask()
        ctrl, shift = Gdk.ModifierType.CONTROL_MASK, Gdk.ModifierType.SHIFT_MASK
        if mods not in (ctrl, ctrl | shift):
            return False
        letra = (Gdk.keyval_name(ev.keyval) or "").lower()
        if letra == "v":
            self.colar()
            return True
        if letra == "c":    # com selecao copia; sem selecao, Ctrl+C e a interrupcao de sempre
            def copiar(v):
                texto = v.to_string()
                if texto:
                    Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).set_text(texto, -1)
                elif mods == ctrl:
                    self.js("window.canteiroTerm.input('\\x03')")
            self.js("const t = window.canteiroTerm, s = t.getSelection(); t.clearSelection(); return s", copiar)
            return True
        return False

    def colar(self):
        area = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        arquivos = [Gio.File.new_for_uri(u).get_path() for u in area.wait_for_uris() or []]
        arquivos = [a for a in arquivos if a]
        texto = None if arquivos else area.wait_for_text()
        if arquivos:
            texto = " ".join('"%s"' % a if " " in a else a for a in arquivos) + " "
        # Foto: sem texto junto, ou so com o endereco dela (o navegador copia os dois).
        so_link = not texto or (texto.startswith("http") and not any(c.isspace() for c in texto))
        foto = area.wait_for_image() if not arquivos and so_link else None
        if foto:
            png = foto.save_to_bufferv("png", [], [])[1]
            self.js("window.canteiroFoto(b)", b=base64.b64encode(png).decode())
        elif texto:
            self.js("window.canteiroTerm.paste(t)", t=texto)

    # ---------- pedidos da pagina ----------

    def pedido(self, _, valor, resposta):
        nome, contexto = valor.to_string(), valor.get_context()
        if nome == "topo":
            self.no_topo = not self.no_topo
            self.set_keep_above(self.no_topo)
            resposta.return_value(JavaScriptCore.Value.new_boolean(contexto, self.no_topo))
        elif nome == "anexar":
            resposta.return_value(JavaScriptCore.Value.new_string(contexto, json.dumps(self.escolher())))
        else:
            resposta.return_value(JavaScriptCore.Value.new_boolean(contexto, True))
            self.destroy()
        return True

    def escolher(self):
        caixa = Gtk.FileChooserDialog(title="Anexar ao prompt", parent=self, action=Gtk.FileChooserAction.OPEN)
        caixa.add_buttons("Cancelar", Gtk.ResponseType.CANCEL, "Anexar", Gtk.ResponseType.OK)
        caixa.set_default_response(Gtk.ResponseType.OK)
        caixa.set_select_multiple(True)
        caixa.set_keep_above(True)    # a janela flutuante nao pode cobrir a escolha
        lista = caixa.get_filenames() if caixa.run() == Gtk.ResponseType.OK else []
        caixa.destroy()
        return lista

    def navegar(self, _, decisao, tipo):
        if tipo == WebKit2.PolicyDecisionType.RESPONSE:
            return False
        alvo = urlsplit(decisao.get_navigation_action().get_request().get_uri())
        if tipo == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION or alvo.netloc != self.url.netloc:
            decisao.ignore()
            return True
        return False

    def falhou(self, _web, _evento, _uri, erro):
        print("pip:", erro.message, file=sys.stderr, flush=True)
        os._exit(1)

    # ---------- teste ----------

    def carregou(self, _, evento):
        if evento == WebKit2.LoadEvent.FINISHED and self.foto:   # digita, espera o eco, fotografa e sai
            self.js("window.canteiroTerm.input('oi do linux'); window.canteiroFoto('iVBORw0KGgo=');"
                    "document.getElementById('ditar').click()")
            GLib.timeout_add(2000, self.fotografar)

    def fotografar(self):
        def pronta(web, r):
            web.get_snapshot_finish(r).write_to_png(self.foto)
            print("janela", *self.get_position(), *self.get_size(), "topo", self.no_topo, flush=True)
            self.destroy()
        self.web.get_snapshot(WebKit2.SnapshotRegion.VISIBLE,
                              WebKit2.SnapshotOptions.TRANSPARENT_BACKGROUND, None, pronta)
        return False


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        sys.exit("falta a url da ponte")
    foto = args[args.index("--foto") + 1] if "--foto" in args else None
    desloc = int(args[1]) if len(args) > 1 and args[1].isdigit() else 0
    Janela(args[0], desloc, foto)
    Gtk.main()
