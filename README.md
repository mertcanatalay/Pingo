# Pingo

Git dostu, masaüstünde çalışan API test aracı. Koleksiyonlar kapalı bir bulutta değil, seçtiğin klasörde okunabilir JSON dosyaları olarak durur. Hesap gerekmez; istersen kendi sunucun üzerinden cihazlar arasında eşitleyebilirsin.

![GraphQL sorgusu ve yanıtı](docs/graphql.png)

## Neden?

Postman benzeri araçlarda koleksiyonlar çoğunlukla o aracın hesabına bağlıdır. Pingo'da her istek ayrı bir dosyadır: projenle birlikte Git'e girer, değişiklikler satır satır görünür, ekip arkadaşın depoyu çekince aynı istekleri açar.

```diff
- "url": "{{baseUrl}}/auth/login"
+ "url": "{{baseUrl}}/v2/auth/login"
```

## Özellikler

| Alan | Destek |
|---|---|
| **HTTP** | 7 metot; JSON, metin, form ve dosya (multipart) gövdesi; Bearer ve Basic Auth |
| **GraphQL** | Sorgu ve değişken editörleri, şemadan otomatik tamamlama |
| **Gerçek zamanlı** | WebSocket, SignalR, Socket.IO, SSE |
| **Çalışma düzeni** | Sekmeler, koleksiyonlar, geçmiş, `{{değişken}}` destekli ortamlar |
| **cURL** | Komutu yapıştırınca alanlar dolar; istek cURL olarak kopyalanır |
| **Eşitleme** | İsteğe bağlı hesap; çakışan değişiklikleri yan yana gösterir |

Henüz olmayanlar: gRPC, OAuth 2.0 ile otomatik token alma, GraphQL subscription, istemci sertifikası (mTLS).

| Socket.IO | Canlı SSE akışı |
|---|---|
| ![Socket.IO bağlantısı](docs/socketio.png) | ![SSE akışı](docs/sse.png) |

## Nasıl çalışır?

```mermaid
flowchart LR
  UI["React arayüzü"] <-->|"preload köprüsü"| Main["Electron main process"]
  Main -->|"HTTP, WebSocket…"| Target["Test edilen API"]
  Main <--> Files["JSON koleksiyon klasörü"]
  Main <-->|"isteğe bağlı eşitleme"| Api["PingoApi (Express)"]
  Api <--> Db[("PostgreSQL")]
```

İstekleri tarayıcı değil Node.js gönderir; bu yüzden CORS engeli yoktur ve `localhost`'taki API'ler de test edilebilir. Eşitleme sunucusu test isteklerini görmez, yalnızca koleksiyon dosyalarını saklar.

| Klasör | İçerik |
|---|---|
| [PingoApp](PingoApp) | Masaüstü uygulaması: Electron, React, TypeScript |
| [PingoApi](PingoApi) | Hesap ve eşitleme sunucusu: Node.js, Express, PostgreSQL |

## Başlangıç

Node.js 22.18 veya üstü gerekir. Uygulama tek başına çalışır:

```bash
cd PingoApp
npm install
npm run dev
```

VS Code'da `Pingo` klasörünü açıp F5'e basmak uygulamayı ve API'yi birlikte başlatır (**Pingo (App + API)**). İki klasörde de `npm install` yapılmış, `PingoApi/.env` hazır ve PostgreSQL açık olmalı.

Eşitlemeyi de denemek için [PingoApi kurulumuna](PingoApi/README.md) bak. Uygulama macOS'ta (Apple Silicon) denendi; Windows ve Linux paket ayarları var ama denenmedi.

## Güvenlik kararları

- **Gizli değişkenler** işletim sisteminin şifrelemesiyle saklanır; koleksiyon klasörüne yazılmaz, sunucuya gönderilmez. İsteğe doğrudan yazılan bir token ise dosyaya düz metin olarak girer; `{{token}}` kullan.
- **Arayüz yalıtılmıştır:** sandbox ve `contextIsolation` açık, Node.js erişimi kapalı.
- **Dosya yükleme:** yalnızca bu bilgisayarda dosya penceresinden seçilen dosyalar gönderilir. Başkasından alınan bir koleksiyon, habersizce dosya yükleyemez.
- **TLS:** kendinden imzalı sertifikalar yalnızca `localhost` için kabul edilir.
- **Eşitleme:** iki tarafta da değişen dosya ezilmez, kullanıcıya sorulur. Parolalar scrypt ile, oturum token'ları özet olarak saklanır.

![Çakışma ekranı](docs/cakisma.png)

## Testler

| Komut | Klasör | Ne dener? |
|---|---|---|
| `npm test` | PingoApp | İstek motoru, cURL, depolama ve gerçek zamanlı bağlantılar |
| `npm run test:e2e` | PingoApp | Uygulamayı açıp ana akışı dener (panoyu değiştirir) |
| `npm run test:cloud` | PingoApp | İki uygulamayı gerçek API ve PostgreSQL üzerinden eşitler |
| `npm test` | PingoApi | API'yi geçici bir PostgreSQL veritabanında dener |
