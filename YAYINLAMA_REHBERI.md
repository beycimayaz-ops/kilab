# KILAB Yayınlama Rehberi

Bu paket iki tamamen ayrı siteden oluşur:
1. **`index.html`**: Kullanıcıların girdiği ana KILAB Karaoke & Canlı Sahne sitesi (içinde admin paneli kesinlikle yoktur).
2. **`kilab-admin-portal.html`**: Tamamen ayrı bir sitede/portta çalışan, kullanıcı adı + şifre + PIN korumalı Admin Portalı.

## Varsayılan Admin Giriş Bilgileri
- **Kullanıcı Adı:** `kilab_root`
- **Şifre:** `KilabAdmin!2026`
- **Güvenlik PIN:** `4829`
*(Canlıya almadan önce `kilab-admin-portal.html` içindeki `ADMIN_CREDS` değerini mutlaka değiştirin.)*

## 1. Hızlı Yayınlama (Render / Railway / VPS)
```bash
npm install
npm start
```
- Ana Site: `http://sunucu-ip:3000` (veya `kilab.com`)
- Ayrı Admin Portalı: `http://sunucu-ip:4000` (veya ayrı bir domain / alt domain: `yonetim.kilab-panel.com`)

## 2. Statik Yayınlama (Vercel / Netlify / Cloudflare Pages)
- Ana site için yalnızca `index.html` dosyasını bir projeye yükleyin.
- Admin paneli için `kilab-admin-portal.html` dosyasını (`index.html` olarak adlandırıp) **tamamen farklı bir projeye ve farklı bir linke** yükleyin.
