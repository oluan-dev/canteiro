// Janela do PiP no Mac: uma sessao do Canteiro flutuando por cima de tudo.
// Faz o papel do pip.pyw (Windows). Compilar: pip/mac/compilar.sh
// Uso: canteiro-pip <url da ponte> [deslocamento] [--foto arquivo.png]
import AppKit
import WebKit

final class Web: WKWebView { override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true } }

final class Painel: NSWindow {
    weak var web: Web?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func sendEvent(_ e: NSEvent) {
        if e.type == .leftMouseDown {
            let p = e.locationInWindow, f = frame.size
            if p.x > f.width - 18 && p.y < 18 { esticar(); return }
            if p.y > f.height - 30 && p.x < f.width - 126 {   // barra de cima, fora dos botoes
                NSApp.activate(ignoringOtherApps: true); makeKeyAndOrderFront(nil); performDrag(with: e); return
            }
        }
        super.sendEvent(e)
    }
    private func esticar() {
        let ini = NSEvent.mouseLocation, f = frame
        while let e = nextEvent(matching: [.leftMouseDragged, .leftMouseUp]), e.type != .leftMouseUp {
            let m = NSEvent.mouseLocation
            let w = max(minSize.width, f.width + m.x - ini.x), h = max(minSize.height, f.height - (m.y - ini.y))
            setFrame(CGRect(x: f.minX, y: f.maxY - h, width: w, height: h), display: true)
        }
    }
    private func fotoCopiada() -> Data? {
        let area = NSPasteboard.general
        if let png = area.data(forType: .png) { return png }
        return area.data(forType: .tiff).flatMap { NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) }
    }
    override func performKeyEquivalent(with e: NSEvent) -> Bool {
        guard e.modifierFlags.intersection([.command, .control, .option, .shift]) == .command else { return super.performKeyEquivalent(with: e) }
        let area = NSPasteboard.general
        switch e.charactersIgnoringModifiers {
        case "c":
            web?.evaluateJavaScript("window.canteiroTerm.getSelection()") { r, _ in
                if let s = r as? String, !s.isEmpty { area.clearContents(); area.setString(s, forType: .string) }
            }
        case "v":
            let arq = (area.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []).map(\.path)
            let texto = arq.isEmpty ? area.string(forType: .string) : arq.map { $0.contains(" ") ? "\"\($0)\"" : $0 }.joined(separator: " ") + " "
            // Foto: sem texto junto, ou so com o endereco dela (o Safari copia os dois).
            let soLink = texto.map { $0.hasPrefix("http") && !$0.contains(where: \.isWhitespace) } ?? true
            if arq.isEmpty, soLink, let png = fotoCopiada() {
                web?.callAsyncJavaScript("window.canteiroFoto(b)", arguments: ["b": png.base64EncodedString()], in: nil, in: .page, completionHandler: nil)
            } else if let texto {
                web?.callAsyncJavaScript("window.canteiroTerm.paste(t)", arguments: ["t": texto], in: nil, in: .page, completionHandler: nil)
            }
        case "w", "q": NSApp.terminate(nil)
        default: return super.performKeyEquivalent(with: e)
        }
        return true
    }
}

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    let url: URL, desloc: CGFloat, foto: String?
    var j: Painel!, web: Web!
    init(_ u: URL, _ d: CGFloat, _ f: String?) { url = u; desloc = d; foto = f }

    func applicationDidFinishLaunching(_ n: Notification) {
        let a = (NSScreen.main ?? NSScreen.screens[0]).visibleFrame
        j = Painel(contentRect: CGRect(x: a.maxX - 500, y: a.minY + 40, width: 460, height: 440), styleMask: [.borderless, .resizable], backing: .buffered, defer: false)
        j.title = "Canteiro"; j.minSize = CGSize(width: 280, height: 200); j.isReleasedWhenClosed = false
        j.level = .floating; j.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        j.isOpaque = false; j.backgroundColor = .clear; j.hasShadow = true
        j.appearance = NSAppearance(named: .darkAqua)   // o claude colore para fundo escuro
        if foto == nil { j.setFrameAutosaveName("pip") }
        j.setFrameOrigin(CGPoint(x: j.frame.minX - desloc, y: j.frame.minY + desloc))
        if !NSScreen.screens.contains(where: { $0.visibleFrame.contains(CGPoint(x: j.frame.midX, y: j.frame.midY)) }) {
            j.setFrameOrigin(CGPoint(x: a.midX - j.frame.width / 2, y: a.midY - j.frame.height / 2))
        }

        let cfg = WKWebViewConfiguration(), c = cfg.userContentController
        c.addScriptMessageHandler(self, contentWorld: .page, name: "pip")
        c.addUserScript(WKUserScript(source: """
            const ped = n => window.webkit.messageHandlers.pip.postMessage(n);
            window.pywebview = { api: { arrastar() {}, esticar() {}, topo: () => ped('topo'), anexar: () => ped('anexar'), sair: () => ped('sair') } };
            document.documentElement.classList.add('mac');
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let v = NSVisualEffectView(); v.material = .hudWindow; v.state = .active; v.blendingMode = .behindWindow
        v.wantsLayer = true; v.layer?.cornerRadius = 12; v.layer?.masksToBounds = true
        web = Web(frame: v.bounds, configuration: cfg); web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground"); web.navigationDelegate = self
        v.addSubview(web); j.contentView = v; web.frame = v.bounds; j.web = web
        web.load(URLRequest(url: url))
        NSApp.activate(ignoringOtherApps: true); j.makeKeyAndOrderFront(nil); j.orderFrontRegardless(); j.makeFirstResponder(web)
    }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler r: @escaping (Any?, String?) -> Void) {
        if m.body as? String == "topo" {
            j.level = j.level == .floating ? .normal : .floating
            r(j.level == .floating, nil)
        } else if m.body as? String == "anexar" {
            let p = NSOpenPanel()
            p.allowsMultipleSelection = true; p.canChooseDirectories = false
            p.prompt = "Anexar"; p.message = "Anexar ao prompt"
            p.level = .modalPanel   // a janela flutuante nao pode cobrir a escolha
            NSApp.activate(ignoringOtherApps: true)
            p.begin { ok in
                r(ok == .OK ? p.urls.map(\.path) : [], nil)
                self.j.makeKeyAndOrderFront(nil)
            }
        } else { r(true, nil); NSApp.terminate(nil) }
    }
    func webView(_ w: WKWebView, decidePolicyFor n: WKNavigationAction, decisionHandler d: @escaping (WKNavigationActionPolicy) -> Void) {
        d(n.request.url?.host == url.host && n.request.url?.port == url.port ? .allow : .cancel)
    }
    func falhou(_ e: Error) { FileHandle.standardError.write("pip: \(e)\n".data(using: .utf8)!); exit(1) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { falhou(e) }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        guard let foto else { return }   // teste: digita, espera o eco, fotografa e sai
        w.evaluateJavaScript("window.canteiroTerm.input('oi do mac')")
        w.evaluateJavaScript("window.canteiroFoto('iVBORw0KGgo='); document.getElementById('ditar').click()")
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            w.takeSnapshot(with: nil) { i, _ in
                if let t = i?.tiffRepresentation, let p = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]) { try? p.write(to: URL(fileURLWithPath: foto)) }
                print("janela", self.j.frame, "topo", self.j.level == .floating, "visivel", self.j.isVisible); exit(0)
            }
        }
    }
}

let a = CommandLine.arguments
guard a.count > 1, let u = URL(string: a[1]) else { print("falta a url da ponte"); exit(2) }
let foto = a.firstIndex(of: "--foto").flatMap { $0 + 1 < a.count ? a[$0 + 1] : nil }
let app = NSApplication.shared, dono = App(u, a.count > 2 ? CGFloat(Double(a[2]) ?? 0) : 0, foto)
app.delegate = dono; app.setActivationPolicy(.accessory); app.run()
