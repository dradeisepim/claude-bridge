// Claude Bridge para iPhone (protótipo) — abre o Claude Bridge do computador dentro do app,
// com a voz humana tocando sozinha (sem precisar tocar na tela) e o microfone liberado para o ditado.
// Compilar: veja ../README.md (precisa de um Mac com Xcode 15+; iOS 16+).
import SwiftUI
import WebKit
import AVFoundation

@main
struct ClaudeBridgeApp: App {
    @AppStorage("link") private var link: String = ""
    init() {
        // toca a voz mesmo com a chave do silencioso ligada e mistura com outros sons de forma educada
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
    }
    var body: some Scene {
        WindowGroup {
            if Self.valido(link) { ChatView(link: link, aoConfigurar: { link = "" }) }
            else { ConfigView(link: $link) }
        }
    }
    /// Mesmo formato do app Android: https://...#t=CODIGO
    static func valido(_ s: String) -> Bool {
        s.range(of: #"^https?://\S+#t=[\w-]{10,}.*$"#, options: .regularExpression) != nil
    }
}

struct ConfigView: View {
    @Binding var link: String
    @State private var texto = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("✳ Claude Bridge").font(.largeTitle).bold().foregroundColor(Color(red: 0.85, green: 0.47, blue: 0.34))
            Text("No computador, abra o Claude Bridge → Instalador → Celular e copie o link de acesso. Cole aqui:")
            TextField("https://…ts.net/#t=CODIGO", text: $texto)
                .textFieldStyle(.roundedBorder).autocorrectionDisabled().textInputAutocapitalization(.never)
            HStack {
                Button("Colar") { texto = UIPasteboard.general.string ?? texto }
                Spacer()
                Button("Salvar") { link = texto.trimmingCharacters(in: .whitespaces) }
                    .buttonStyle(.borderedProminent).disabled(!ClaudeBridgeApp.valido(texto))
            }
            Text("Fora de casa, o app Tailscale precisa estar ligado neste iPhone.").font(.footnote).foregroundColor(.secondary)
            Spacer()
        }.padding()
    }
}

struct ChatView: View {
    let link: String
    let aoConfigurar: () -> Void
    var body: some View { WebView(url: URL(string: link + "&app=1")!, aoConfigurar: aoConfigurar).ignoresSafeArea(.container, edges: .bottom) }
}

struct WebView: UIViewRepresentable {
    let url: URL
    let aoConfigurar: () -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []   // a resposta chega depois: a voz toca sem toque na tela
        let web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false
        web.isOpaque = false; web.backgroundColor = UIColor(red: 0.13, green: 0.13, blue: 0.13, alpha: 1)
        web.load(URLRequest(url: url))
        context.coordinator.web = web
        return web
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let pai: WebView
        weak var web: WKWebView?
        private var tentativas = 0
        init(_ p: WebView) { pai = p }

        // microfone para o ditado (o iOS pergunta uma vez; depois o app libera sozinho para o próprio computador)
        func webView(_ w: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo,
                     type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host == pai.url.host ? .grant : .deny)
        }
        // links de fora abrem no Safari
        func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let u = a.request.url, u.host != pai.url.host, a.navigationType == .linkActivated {
                UIApplication.shared.open(u); decisionHandler(.cancel); return
            }
            decisionHandler(.allow)
        }
        func webView(_ w: WKWebView, didFinish n: WKNavigation!) { tentativas = 0 }
        // sem conexão (Tailscale desligado, computador reiniciando): mostra aviso e tenta de novo sozinho
        func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { semConexao(w, e) }
        func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { semConexao(w, e) }
        private func semConexao(_ w: WKWebView, _ e: Error) {
            tentativas += 1
            let html = """
            <html><body style="background:#212121;color:#eee;font-family:-apple-system;padding:28px;line-height:1.5">
            <div style="font-size:44px;color:#D97757">✳</div><h2>Não consegui ligar ao computador</h2>
            <p style="color:#b0b0b0">Confira o Tailscale neste iPhone e se o computador está ligado. Tentando de novo…</p>
            <p style="color:#777;font-size:13px">\(e.localizedDescription)</p></body></html>
            """
            w.loadHTMLString(html, baseURL: nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + min(15, 2 * Double(tentativas))) { [weak w, url = pai.url] in
                w?.load(URLRequest(url: url))
            }
        }
    }
}
