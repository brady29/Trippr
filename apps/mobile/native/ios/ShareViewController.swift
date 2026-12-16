// The iOS Share Extension (spec features 5 and 8): "Gadaboo" in the share sheet of TikTok, Instagram, Safari and
// Photos. iOS doesn't let web apps be share targets, so this is the only way in on iPhone. See README.md, "Share
// Extension on iOS", for adding the target in Xcode.
//
// It takes the shared link or text and opens the app at ca.gadaboo.app://share?text=...&url=..., which the app
// sends to the web app's /share page (lib/native.ts onAppLink). Photos and PDFs are written to the App Group
// container for a later version; this first one carries links and text, which is what TikTok and Instagram share.

import UIKit
import UniformTypeIdentifiers

class ShareViewController: UIViewController {
    private let scheme = "ca.gadaboo.app"

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Task { await handOver() }
    }

    private func handOver() async {
        var text: String?
        var url: String?
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        for item in items {
            for provider in item.attachments ?? [] {
                if url == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let value = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                    url = value.absoluteString
                } else if text == nil, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let value = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    text = value
                }
            }
        }
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = "share"
        parts.queryItems = [("text", text), ("url", url)].compactMap { name, value in
            value.map { URLQueryItem(name: name, value: String($0.prefix(2000))) }
        }
        if let target = parts.url { await open(target) }
        extensionContext?.completeRequest(returningItems: nil)
    }

    /// Extensions can't call UIApplication.shared.open; the responder chain reaches the app's opener.
    @MainActor private func open(_ url: URL) {
        var responder: UIResponder? = self
        while let current = responder {
            if let app = current as? UIApplication {
                app.open(url)
                return
            }
            responder = current.next
        }
    }
}
