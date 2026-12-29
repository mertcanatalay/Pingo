# PingoApp

Pingo'nun masaüstü uygulaması (Electron, React, TypeScript). Projenin tanıtımı [ana README](../README.md)'de.

```bash
npm install
npm run dev        # geliştirme
npm run build      # tip denetimi + derleme
npm start          # derlenmiş uygulamayı aç
npm test           # birim testleri
npm run test:e2e   # uygulamayı açıp ana akışı dener (panoyu değiştirir)
npm run test:cloud # iki uygulamayı PingoApi üzerinden eşitler
npm run dist       # kurulum dosyası üretir (dist/)
```

## Yapı

- `src/main`: istek motoru, dosya depolama, IPC
- `src/preload`: arayüz ile main arasındaki köprü
- `src/renderer`: React arayüzü
- `src/shared`: ortak tipler ve saf fonksiyonlar

## Veriler

- İstekler, seçilen klasörde ayrı `.json` dosyalarıdır (tek seviye alt klasör).
- Ortamlar `.pingo/environments.json` içindedir; **Gizli** işaretli değerler buraya yazılmaz.
- Gizli değerler (işletim sistemi şifrelemesiyle), geçmiş (son 500) ve ayarlar uygulamanın kendi veri klasöründedir.
- Header, URL veya gövdeye doğrudan yazılan token dosyaya düz metin olarak kaydedilir. `{{token}}` ile gizli değişken kullanın.

## Sekmeler ve dosya yükleme

- ⌘/Ctrl+T yeni sekme, ⌘/Ctrl+W kapat, Ctrl+Tab sonraki sekme. Açık sekmeler uygulama kapanınca hatırlanmaz.
- Body → **Form + dosya (multipart)** ile dosya gönderilir. İstek dosyasına yalnızca dosyanın yolu yazılır.
- Yalnızca bu bilgisayarda dosya penceresinden seçilmiş dosyalar gönderilebilir; başkasından gelen koleksiyonda dosyayı yeniden seçmek gerekir.

## GraphQL ve SSE

- Body → **GraphQL**: sorgu ve değişkenler ayrı editörlerdedir. **Şemayı al** otomatik tamamlamayı açar (sunucuda introspection açık olmalı).
- Yanıt `text/event-stream` ise olaylar geldikçe listelenir (son 1000). **Durdur** ile kapatılır; kopunca kendiliğinden yeniden bağlanmaz.

## Hesap ve eşitleme (isteğe bağlı)

- **Hesap** düğmesinden [PingoApi](../PingoApi) sunucusuna giriş yapılır, açık klasör bir koleksiyona bağlanır. **Eşitle** elle çalıştırılır.
- İki cihazda da değişen istekler sorulur; hiçbiri sessizce ezilmez.
- Gizli değişkenlerin değeri gönderilmez, her bilgisayarda ayrıca girilir. İsteğe doğrudan yazılan token'lar gönderilir.
- `npm run test:cloud`: gerçek API ve PostgreSQL ile iki cihazlı test (PingoApi kurulu ve `.env` dosyası hazır olmalı).

## Bağlantılar

- cURL: komutu URL alanına yapıştırın ya da **cURL** düğmesini kullanın. Dışa aktarırken gizli değişkenler `{{ad}}` olarak kalır.
- WebSocket ve SignalR (JSON protokolü, WebSocket taşıması) desteklenir. Son bağlantı ayarı hatırlanır, koleksiyona kaydedilmez.
- Socket.IO (sunucu v3 ve üstü): URL'deki yol namespace sayılır; `auth` verisi ve sunucu yolu **El sıkışma** sekmesindedir. Gelen bütün olaylar listelenir.
- Kendinden imzalı sertifikalar yalnızca localhost için kabul edilir.
- Gerçek bir hub ile test: `HUB_URL=http://localhost:5000/chat npm test` (`SendMessage(user, message)` → `ReceiveMessage`, mesaj uzunluğunu döndürmeli).
