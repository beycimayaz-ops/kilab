# KILAB & KILAB ADMİN Yayınlama ve Güncelleme Rehberi

## 1. GitHub Güncellerken Hangi Dosyalar Değişir, Hangileri Dokunulmaz?

**Her güncellemede SADECE bu dosyaları yükleyin / üzerine yazın:**
- **KILAB deposu (`kilab`)**: `index.html`, `server.js`, `package.json`, `YAYINLAMA_REHBERI.md`
- **KILAB ADMİN deposu (`klbadmnwork`)**: `index.html`, `server.js`, `package.json`

**GitHub'a ASLA yüklememeniz / üzerine yazmamanız gereken dosyalar (varsa olduğu gibi bırakın):**
- `.env` (Gizli anahtarlar ve şifreleme ayarları)
- `kilab-db.json` (Yerel yedek veritabanı)
- `admins-db.json` (Yerel admin hesapları veritabanı)
- `uploads/` veya `audio/` klasörleri

> Not: Render üzerindeki canlı veritabanınız **Supabase** (`SUPABASE_URL` ve `SUPABASE_KEY`) üzerinde tutulduğu için, yalnızca yukarıdaki 3–4 kod dosyasını güncellediğinizde kullanıcı e-postaları, şifreler, coinler, hediye çantaları, şikayet arşivleri ve admin yetkileri korunur.

## 2. Render Ortam Değişkenleri (Environment Variables)

### KILAB (`kilab.onrender.com`)
- `SUPABASE_URL`: `https://ltmrrsbeatvmiouvbrdl.supabase.co`
- `SUPABASE_KEY`: Supabase `sb_secret_...` anahtarınız
- `KILAB_ADMIN_SECRET`: KILAB ADMİN ile aynı gizli anahtar

### KILAB ADMİN (`klbadmnwork.onrender.com`)
- `KILAB_API_URL`: `https://kilab.onrender.com`
- `SUPABASE_URL`: `https://ltmrrsbeatvmiouvbrdl.supabase.co`
- `SUPABASE_KEY`: Supabase `sb_secret_...` anahtarınız
- `KILAB_ADMIN_SECRET`: KILAB ile aynı gizli anahtar

## 3. Adım Adım Güncelleme
1. İndirdiğiniz `kilab-deploy.zip` içindeki dosyaları (`index.html`, `server.js`, `package.json`, `YAYINLAMA_REHBERI.md`) GitHub'daki `kilab` deponuza yükleyip commit edin.
2. İndirdiğiniz `klbadmnwork-deploy.zip` içindeki dosyaları (`index.html`, `server.js`, `package.json`) GitHub'daki `klbadmnwork` deponuza yükleyip commit edin.
3. Render panelinde her iki servis için **Manual Deploy -> Deploy latest commit** (veya otomatik deploy aktifse tamamlanmasını bekleyin).
4. Kontrol için tarayıcıda `https://kilab.onrender.com/api/health` adresini açıp `"supabaseConfigured": true` göründüğünü doğrulayın.
