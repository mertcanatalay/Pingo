# PingoApi

[Pingo](../README.md) için isteğe bağlı hesap ve koleksiyon eşitleme sunucusu (Node.js, TypeScript, Express, PostgreSQL). Node 22.18+ TypeScript'i doğrudan çalıştırır; derleme adımı yoktur.

```bash
npm install
cp .env.example .env   # içindeki PAROLA'yı değiştir
npm run dev        # http://127.0.0.1:4000, migration'lar açılışta uygulanır
npm test           # geçici bir veritabanında çalışır
npm run typecheck
```

## Veritabanı

Çalışan herhangi bir PostgreSQL (17 ile denendi) yeterlidir. Bir kez kullanıcı ve veritabanı aç:

```sql
CREATE ROLE pingo LOGIN CREATEDB PASSWORD 'güçlü-bir-parola';
CREATE DATABASE pingo OWNER pingo;
```

`CREATEDB` yalnızca testlerin geçici veritabanı açabilmesi içindir; canlı sunucuda verme.

## Uçlar

`/auth/register`, `/auth/login` ve `/health` dışındakiler `Authorization: Bearer <token>` ister. Hatalar `{ "error": { "code", "message" } }` biçimindedir.

| Uç | Açıklama |
|---|---|
| `POST /auth/register` | `{ email, name, password }` → `{ user, token }` |
| `POST /auth/login` | `{ email, password }` → `{ user, token }` |
| `POST /auth/logout` | Bu oturumu kapatır |
| `GET /me`, `DELETE /me` | Hesap bilgisi; `{ password }` ile hesabı ve bütün verisini siler |
| `POST /me/password` | `{ currentPassword, newPassword }`; diğer oturumları kapatır |
| `GET`, `POST /workspaces` | Koleksiyon klasörleri: listele, `{ name }` ile oluştur |
| `PATCH`, `DELETE /workspaces/:id` | Yeniden adlandır, sil |
| `GET /workspaces/:id/changes?since=N` | N. revizyondan sonraki değişiklikler; `data: null` silinmiş demektir |
| `POST /workspaces/:id/changes` | `{ changes: [{ path, baseVersion, data }] }` → `{ revision, applied, conflicts }` |

## Eşitleme

Her dosyanın bir sürümü vardır. İstemci bildiği son sürümü `baseVersion` olarak gönderir (yeni dosyada 0). Sunucudaki sürüm farklıysa dosya yazılmaz, sunucudaki hâli `conflicts` içinde döner; kararı kullanıcı verir. Gizli değişkenlerin değeri kabul edilmez.

## Yayına almadan önce

HTTPS (ters vekil), güçlü veritabanı parolası, yedekleme, e-posta doğrulama ve parola sıfırlama gerekir. Hız sınırı bellektedir; birden çok sunucuda ortak depo ister.
