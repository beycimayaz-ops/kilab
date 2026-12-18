const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const DB_FILE = path.join(__dirname, 'kilab-db.json');
const CLOUD_DB_URL = process.env.CLOUD_DB_URL || '';
const CLOUD_DB_KEY = process.env.CLOUD_DB_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_KEY || '').trim();
const AUDIO_DIR = path.join(__dirname, 'audio-cache');
try { if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true }); } catch (e) {}

const rateBuckets = new Map();
function rateLimit(maxReq = 20, windowMs = 60000) {
  return (req, res, next) => {
    const ip = getClientIp(req) || 'unknown';
    const key = req.path + '|' + ip;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxReq) {
      return res.status(429).json({ ok: false, error: 'Çok fazla istek gönderildi. Lütfen biraz bekleyin.' });
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets.entries()) { if (now > b.resetAt) rateBuckets.delete(k); }
}, 120000);
const DEFAULT_WELCOME_TEXT = "KILAB'a hoş geldin! 🎤✨ Uygulamamızda topluluk kurallarına ve diğer kullanıcılara saygıya dikkat edilmelidir. Şarkıların, düetlerin ve eğlencenin tadını çıkar! 🎶🔥";

function hashPassword(pw) {
  return crypto.createHash('sha256').update(String(pw || '')).digest('hex');
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  let ip = Array.isArray(fwd) ? fwd[0] : (fwd ? String(fwd).split(',')[0] : (req.socket && req.socket.remoteAddress) || '');
  ip = String(ip || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

function isIpOrDeviceBanned(ip, deviceId) {
  if (!sharedState) return false;
  const ips = Array.isArray(sharedState.bannedIPs) ? sharedState.bannedIPs : [];
  const devs = Array.isArray(sharedState.bannedDevices) ? sharedState.bannedDevices : [];
  if (ip && ips.includes(ip)) return true;
  if (deviceId && devs.includes(deviceId)) return true;
  return false;
}

function recordUserNetwork(u, ip, deviceId) {
  if (!u) return;
  if (ip) {
    u.lastIp = ip;
    u.ipHistory = Array.isArray(u.ipHistory) ? u.ipHistory : [];
    if (!u.ipHistory.includes(ip)) u.ipHistory.push(ip);
    if (u.ipHistory.length > 20) u.ipHistory = u.ipHistory.slice(-20);
  }
  if (deviceId) {
    u.deviceId = deviceId;
    u.deviceHistory = Array.isArray(u.deviceHistory) ? u.deviceHistory : [];
    if (!u.deviceHistory.includes(deviceId)) u.deviceHistory.push(deviceId);
    if (u.deviceHistory.length > 20) u.deviceHistory = u.deviceHistory.slice(-20);
  }
}

function validateUsername(raw, allowKilab = false) {
  const un = String(raw || '').trim().toLowerCase();
  if (!un || un.length < 3) return { ok: false, error: 'Kullanıcı adı en az 3 karakter olmalıdır.' };
  if (/[ığüşöçİĞÜŞÖÇ]/.test(String(raw || ''))) {
    return { ok: false, error: 'Kullanıcı adında Türkçe karakter (ı, ö, ü, ğ, ş, ç) kullanılamaz!' };
  }
  if (!/^[a-z0-9._-]+$/.test(un)) {
    return { ok: false, error: 'Kullanıcı adında sadece küçük harf, rakam, nokta (.), alt tire (_) ve orta tire (-) kullanılabilir.' };
  }
  if (!allowKilab && un.includes('kilab')) {
    return { ok: false, error: '"kilab" kelimesi sadece resmi yetkililere özeldir, kullanıcı adında kullanılamaz!' };
  }
  return { ok: true, username: un };
}

function ensureOfficialKilabAccount(st) {
  if (!st) return st;
  st.users = st.users || [];
  let official = st.users.find(u => (u.username || '').toLowerCase() === 'kilab');
  if (!official) {
    official = {
      id: 'u_kilab_official',
      uid: '1000000000',
      username: 'kilab',
      displayName: 'KILAB Resmi',
      email: 'official@kilab.tl',
      passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
      bio: 'KILAB Karaoke & Eğlence Resmi Platform Hesabı',
      avatarDataUrl: '',
      coverDataUrl: '',
      isOnline: true,
      lastActiveAt: Date.now(),
      verified: 'black',
      isOfficialAdminAccount: true,
      shinyName: true,
      vipExpiresAt: Date.now() + 100 * 365 * 86400000,
      vipPlan: 'unlimited',
      coins: 999999,
      dailyStarsUsed: 0,
      dailyStarsDate: new Date().toISOString().slice(0, 10),
      giftsReceived: 0,
      receivedGifts: {},
      giftInventory: {},
      earnedFrames: ['official-admin', 'goldvoice'],
      activeFrame: 'official-admin',
      activeTitle: 'Lider Admin',
      titleExpiresAt: null,
      followers: [],
      following: [],
      blockedUsers: [],
      favPerformances: [],
      pinnedPerfId: null,
      deviceId: 'OFFICIAL-KILAB',
      deviceHistory: ['OFFICIAL-KILAB'],
      lastIp: '',
      ipHistory: [],
      privacy: { showProfileViews: true, showOnlineStatus: true, readReceipts: true },
      frozenAt: null,
      freezeExpiresAt: null,
      bannedUntil: null
    };
    st.users.unshift(official);
  }
  if (typeof st.autoWelcomeText !== 'string' || !st.autoWelcomeText.trim()) {
    st.autoWelcomeText = DEFAULT_WELCOME_TEXT;
  }
  return st;
}

function purgeExpiredFrozenUsers(st) {
  if (!st || !Array.isArray(st.users)) return st;
  const now = Date.now();
  const expiredIds = [];
  st.users = st.users.filter(u => {
    if (u && u.frozenAt && u.freezeExpiresAt && now >= u.freezeExpiresAt && !u.isOfficialAdminAccount) {
      expiredIds.push(u.id);
      return false;
    }
    return true;
  });
  if (expiredIds.length) {
    st.deletedUserIds = Array.from(new Set([...(st.deletedUserIds || []), ...expiredIds])).slice(-1000);
  }
  return st;
}

function migrateUsers(st) {
  if (!st) return st;
  st = ensureOfficialKilabAccount(st);
  st = purgeExpiredFrozenUsers(st);
  if (!Array.isArray(st.users)) return st;
  let maxUid = st.users.reduce((mx, u) => {
    const n = Number(u.uid);
    return Number.isFinite(n) && n >= 1000000000 ? Math.max(mx, n) : mx;
  }, 1000000000);
  const seenUids = new Set(['1000000000']);
  st.users = st.users.map(u => {
    const copy = { ...u };
    if (copy.password && !copy.passwordHash) {
      copy.passwordHash = hashPassword(copy.password);
    }
    delete copy.password;
    const isKilab = (copy.username || '').toLowerCase() === 'kilab';
    if (isKilab) {
      copy.uid = '1000000000';
    } else {
      const uidStr = String(copy.uid || '').trim();
      if (!/^\d{10}$/.test(uidStr) || seenUids.has(uidStr)) {
        maxUid += 1;
        copy.uid = String(maxUid);
      }
      seenUids.add(String(copy.uid));
    }
    if (copy.deviceId && !Array.isArray(copy.deviceHistory)) {
      copy.deviceHistory = [copy.deviceId];
    }
    if (copy.lastIp && !Array.isArray(copy.ipHistory)) {
      copy.ipHistory = [copy.lastIp];
    }
    return copy;
  });
  return st;
}

function loadSharedState() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      if (raw) return migrateUsers(JSON.parse(raw));
    }
  } catch (e) {}
  return null;
}

let sharedState = loadSharedState();
let lastSupabaseRead = { ok: null, status: null, error: '', at: null };
let lastSupabaseWrite = { ok: null, status: null, error: '', at: null };

function supabaseHeaders(extra = {}) {
  const h = { 'apikey': SUPABASE_KEY, ...extra };
  if (SUPABASE_KEY && SUPABASE_KEY.startsWith('eyJ')) {
    h['Authorization'] = 'Bearer ' + SUPABASE_KEY;
  }
  return h;
}

async function loadFromCloudIfConfigured() {
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/kilab_state?id=eq.main&select=data`, {
        headers: supabaseHeaders()
      });
      if (r.ok) {
        const rows = await r.json();
        const record = rows && rows[0] && rows[0].data;
        lastSupabaseRead = { ok: true, status: r.status, error: '', at: new Date().toISOString() };
        if (record && Array.isArray(record.users)) {
          sharedState = migrateUsers(record);
          try { fs.writeFileSync(DB_FILE, JSON.stringify(sharedState), 'utf8'); } catch (e) {}
          console.log('Supabase veritabanından veriler yüklendi:', sharedState.users.length, 'kullanıcı');
          return;
        }
      } else {
        const errTxt = await r.text().catch(() => '');
        lastSupabaseRead = { ok: false, status: r.status, error: errTxt.slice(0, 200), at: new Date().toISOString() };
        console.warn('Supabase yükleme HTTP hatası:', r.status, errTxt.slice(0, 200));
      }
    } catch (e) { lastSupabaseRead = { ok: false, status: 0, error: e.message || 'fetch error', at: new Date().toISOString() }; console.warn('Supabase yükleme hatası:', e.message); }
  }
  if (!CLOUD_DB_URL) return;
  try {
    const headers = {};
    if (CLOUD_DB_KEY) {
      headers['X-Master-Key'] = CLOUD_DB_KEY;
      headers['Authorization'] = 'Bearer ' + CLOUD_DB_KEY;
    }
    const res = await fetch(CLOUD_DB_URL, { headers });
    if (!res.ok) return;
    const json = await res.json();
    const record = json.record || json.result || json;
    if (record && Array.isArray(record.users)) {
      if (!sharedState || (record.users.length >= (sharedState.users || []).length)) {
        sharedState = migrateUsers(record);
        try { fs.writeFileSync(DB_FILE, JSON.stringify(sharedState), 'utf8'); } catch (e) {}
        console.log('Bulut veritabanından veriler yüklendi:', sharedState.users.length, 'kullanıcı');
      }
    }
  } catch (e) {
    console.warn('Bulut veritabanı yükleme hatası:', e.message);
  }
}
const cloudLoadPromise = loadFromCloudIfConfigured();

function buildCloudSafePayload(st) {
  let raw = JSON.stringify(st);
  if (Buffer.byteLength(raw, 'utf8') <= 92000) return raw;
  const slimUsers = (keepMedia) => (st.users || []).map(u => ({
    ...u,
    avatarDataUrl: keepMedia && u.avatarDataUrl && u.avatarDataUrl.length <= 2000 ? u.avatarDataUrl : '',
    coverDataUrl: keepMedia && u.coverDataUrl && u.coverDataUrl.length <= 2000 ? u.coverDataUrl : ''
  }));
  let slim = {
    ...st,
    liveRooms: [],
    performances: (st.performances || []).slice(0, 35).map(p => ({ ...p, audioDataUrl: undefined })),
    songs: (st.songs || []).slice(0, 60).map(s => ({ ...s, audioDataUrl: undefined })),
    messages: (st.messages || []).slice(-100),
    notifications: (st.notifications || []).slice(0, 80),
    activities: (st.activities || []).slice(0, 60),
    profileViews: (st.profileViews || []).slice(0, 300),
    maintenanceMode: st.maintenanceMode || { active: false, message: 'Şu an da sitemiz güncelleniyor, en kısa sürede hizmete devam edecektir.' },
    users: slimUsers(true)
  };
  raw = JSON.stringify(slim);
  if (Buffer.byteLength(raw, 'utf8') <= 94000) return raw;
  slim = {
    ...slim,
    performances: (st.performances || []).slice(0, 15).map(p => ({ ...p, audioDataUrl: undefined })),
    songs: (st.songs || []).slice(0, 25).map(s => ({ ...s, audioDataUrl: undefined, lyrics: (s.lyrics || []).slice(0, 10) })),
    messages: (st.messages || []).slice(-40),
    notifications: (st.notifications || []).slice(0, 30),
    activities: (st.activities || []).slice(0, 20),
    profileViews: (st.profileViews || []).slice(0, 150),
    maintenanceMode: st.maintenanceMode || { active: false, message: 'Şu an da sitemiz güncelleniyor, en kısa sürede hizmete devam edecektir.' },
    users: slimUsers(false)
  };
  raw = JSON.stringify(slim);
  if (Buffer.byteLength(raw, 'utf8') <= 94000) return raw;
  // Son çare: Kullanıcı hesapları, şifreler, e-postalar, çoklu hesap (deviceHistory/ipHistory), VIP/Coin ve raporlar %100 korunur
  slim = {
    ...slim,
    performances: [],
    songs: [],
    messages: [],
    notifications: [],
    activities: [],
    voiceRooms: [],
    profileViews: (st.profileViews || []).slice(0, 80),
    maintenanceMode: st.maintenanceMode || { active: false, message: 'Şu an da sitemiz güncelleniyor, en kısa sürede hizmete devam edecektir.' },
    reports: (st.reports || []).slice(0, 60),
    users: slimUsers(false)
  };
  return JSON.stringify(slim);
}

let cloudSaveTimer = null;
function trNowStr() {
  return new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function pushCloudNow() {
  if (SUPABASE_URL && SUPABASE_KEY && sharedState) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/kilab_state`, {
        method: 'POST',
        headers: supabaseHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        }),
        body: JSON.stringify({ id: 'main', data: sharedState, updated_at: new Date().toISOString() })
      });
      if (r.ok) {
        lastSupabaseWrite = { ok: true, status: r.status, error: '', at: new Date().toISOString() };
      } else {
        const errTxt = await r.text().catch(() => '');
        lastSupabaseWrite = { ok: false, status: r.status, error: errTxt.slice(0, 200), at: new Date().toISOString() };
        console.warn('Supabase kayıt uyarısı:', r.status, errTxt.slice(0, 200));
      }
    } catch (e) {
      lastSupabaseWrite = { ok: false, status: 0, error: e.message, at: new Date().toISOString() };
      console.warn('Supabase kayıt hatası:', e.message);
    }
  }
  if (!CLOUD_DB_URL || !sharedState) return;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (CLOUD_DB_KEY) {
      headers['X-Master-Key'] = CLOUD_DB_KEY;
      headers['Authorization'] = 'Bearer ' + CLOUD_DB_KEY;
    }
    const body = buildCloudSafePayload(sharedState);
    const r = await fetch(CLOUD_DB_URL, { method: 'PUT', headers, body });
    if (!r.ok) {
      console.warn('Bulut veritabanı kayıt uyarısı:', r.status);
    }
  } catch (e) {
    console.warn('Bulut veritabanı bağlantı hatası:', e.message);
  }
}

function syncToCloudDebounced() {
  if (((!SUPABASE_URL || !SUPABASE_KEY) && !CLOUD_DB_URL) || !sharedState) return;
  if (cloudSaveTimer) clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(() => { pushCloudNow(); }, 400);
}

process.on('SIGTERM', async () => {
  await pushCloudNow();
  process.exit(0);
});

function persistSharedState(nextState) {
  sharedState = migrateUsers(nextState);
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(sharedState), 'utf8');
  } catch (e) {}
  syncToCloudDebounced();
}

function sanitizeUserForPublic(u, viewerId) {
  const isSelf = viewerId && u.id === viewerId;
  const copy = { ...u };
  delete copy.password;
  delete copy.passwordHash;
  if (!isSelf) {
    delete copy.email;
    delete copy.uid;
    delete copy.deviceId;
    delete copy.deviceHistory;
    delete copy.lastIp;
    delete copy.ipHistory;
    delete copy.frozenAt;
    delete copy.freezeExpiresAt;
  }
  return copy;
}

function sanitizeStateForClient(st, viewerId) {
  if (!st) return null;
  purgeExpiredFrozenUsers(st);
  const delSet = new Set(st.deletedUserIds || []);
  return {
    ...st,
    users: (st.users || [])
      .filter(u => u && !u.deleted && !delSet.has(u.id) && (!u.frozenAt || (viewerId && u.id === viewerId)))
      .map(u => sanitizeUserForPublic(u, viewerId)),
    messages: viewerId
      ? (st.messages || []).filter(m => m.from === viewerId || m.to === viewerId)
      : [],
    notifications: viewerId
      ? (st.notifications || []).filter(n => n.toUserId === viewerId)
      : [],
    profileViews: viewerId
      ? (st.profileViews || []).filter(v => v.targetId === viewerId || v.viewerId === viewerId)
      : [],
    reports: viewerId
      ? (st.reports || []).filter(r => r.reporterId === viewerId)
      : []
  };
}

function sanitizeStateForAdmin(st) {
  if (!st) return null;
  return {
    ...st,
    users: (st.users || []).map(u => {
      const copy = { ...u };
      copy.hasPassword = !!(u.passwordHash || u.password);
      copy.passwordMasked = copy.hasPassword ? '••••••••' : '';
      delete copy.password;
      delete copy.passwordHash;
      return copy;
    }),
    messages: []
  };
}

// Güvenlik Başlıkları & CORS
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use((req, res, next) => {
  if (req.path.toLowerCase().includes('admin') && !req.path.startsWith('/api/admin/')) {
    return res.status(404).send('Sayfa bulunamadı');
  }
  next();
});

app.use(express.json({ limit: '35mb' }));
app.use(express.static(__dirname, {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store');
    }
  }
}));

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/health', async (req, res) => {
  await cloudLoadPromise;
  res.json({
    ok: true,
    supabaseConfigured: !!(SUPABASE_URL && SUPABASE_KEY),
    usersCount: (sharedState && Array.isArray(sharedState.users)) ? sharedState.users.length : 0,
    reportsCount: (sharedState && Array.isArray(sharedState.reports)) ? sharedState.reports.length : 0,
    lastSupabaseRead,
    lastSupabaseWrite
  });
});

app.post('/api/auth/register', rateLimit(15, 60000), async (req, res) => {
  await cloudLoadPromise;
  const ip = getClientIp(req);
  const { email, password, displayName, username, deviceId } = req.body || {};
  if (isIpOrDeviceBanned(ip, deviceId)) {
    return res.status(403).json({ ok: false, error: 'Bu IP adresi veya cihaz platformdan süresiz olarak engellenmiştir.' });
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');
  if (!cleanEmail || !cleanEmail.includes('@') || !cleanPass) {
    return res.status(400).json({ ok: false, error: 'Geçerli e-posta ve şifre zorunludur.' });
  }
  if (!sharedState) {
    sharedState = ensureOfficialKilabAccount({
      users: [], songs: [], performances: [], liveRooms: [], voiceRooms: [],
      messages: [], notifications: [], reports: [], profileViews: [], activities: [],
      bannedIPs: [], bannedDevices: [],
      autoWelcomeText: DEFAULT_WELCOME_TEXT
    });
  } else {
    sharedState = ensureOfficialKilabAccount(sharedState);
  }
  const users = sharedState.users || [];
  if (users.some(u => (u.email || '').toLowerCase() === cleanEmail)) {
    return res.status(409).json({ ok: false, error: 'Bu e-posta adresi zaten kayıtlı!' });
  }

  const rawUn = String(username || cleanEmail.split('@')[0]).trim();
  const vUn = validateUsername(rawUn, false);
  if (!vUn.ok) {
    return res.status(400).json({ ok: false, error: vUn.error });
  }
  const cleanUsername = vUn.username;
  if (users.some(u => (u.username || '').toLowerCase() === cleanUsername)) {
    return res.status(409).json({ ok: false, error: 'Bu kullanıcı adı (@nick) zaten kullanılıyor!' });
  }

  const maxUid = users.reduce((mx, u) => Math.max(mx, Number(u.uid || 1000000000)), 1000000000);
  const official = users.find(u => (u.username || '').toLowerCase() === 'kilab');
  const newUserId = 'u' + Date.now();
  const dev = deviceId || ('DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase());
  const newUser = {
    id: newUserId,
    uid: String(maxUid + 1),
    username: cleanUsername,
    displayName: String(displayName || cleanUsername).trim(),
    email: cleanEmail,
    passwordHash: hashPassword(cleanPass),
    bio: 'KILAB sahnesinde yeni ses',
    avatarDataUrl: '',
    coverDataUrl: '',
    isOnline: true,
    lastActiveAt: Date.now(),
    verified: 'none',
    isOfficialAdminAccount: false,
    shinyName: false,
    vipExpiresAt: Date.now() + 7 * 86400000,
    vipPlan: 'trial',
    trialVipUsed: true,
    coins: 500,
    dailyStarsUsed: 0,
    dailyStarsDate: new Date().toISOString().slice(0, 10),
    giftsReceived: 0,
    receivedGifts: {},
    giftInventory: {},
    earnedFrames: [],
    activeFrame: 'none',
    activeTitle: '',
    titleExpiresAt: null,
    followers: [],
    following: official ? [official.id] : [],
    blockedUsers: [],
    favPerformances: [],
    pinnedPerfId: null,
    deviceId: dev,
    deviceHistory: [dev],
    lastIp: ip,
    ipHistory: ip ? [ip] : [],
    privacy: { showProfileViews: true, showOnlineStatus: true, readReceipts: true },
    frozenAt: null,
    freezeExpiresAt: null,
    bannedUntil: null
  };
  if (official) {
    official.followers = official.followers || [];
    if (!official.followers.includes(newUserId)) official.followers.push(newUserId);
    sharedState.messages = sharedState.messages || [];
    sharedState.messages.push({
      id: 'm_welcome_' + newUserId,
      from: official.id,
      to: newUserId,
      text: sharedState.autoWelcomeText || DEFAULT_WELCOME_TEXT,
      time: 'Şimdi',
      createdAt: Date.now(),
      read: false,
      status: 'delivered',
      requestStatus: 'accepted',
      isAutoWelcome: true,
      invitePerfId: null
    });
  }
  sharedState.users = [...users, newUser];
  persistSharedState(sharedState);
  broadcastState();
  pushCloudNow().catch(() => {});
  res.json({ ok: true, user: sanitizeUserForPublic(newUser, newUser.id) });
});

app.post('/api/auth/login', rateLimit(20, 60000), async (req, res) => {
  await cloudLoadPromise;
  const ip = getClientIp(req);
  const { email, password, deviceId } = req.body || {};
  if (isIpOrDeviceBanned(ip, deviceId)) {
    return res.status(403).json({ ok: false, error: 'Bu IP adresi veya cihaz platformdan süresiz olarak engellenmiştir.' });
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');
  if (!sharedState || !Array.isArray(sharedState.users)) {
    return res.status(401).json({ ok: false, error: 'Kayıtlı kullanıcı bulunamadı.' });
  }
  const passH = hashPassword(cleanPass);
  const user = sharedState.users.find(u =>
    (u.email || '').toLowerCase() === cleanEmail &&
    (u.passwordHash === passH || u.password === cleanPass)
  );
  if (!user) {
    return res.status(401).json({ ok: false, error: 'E-posta veya şifre hatalı!' });
  }
  if (user.deleted || (sharedState.deletedUserIds || []).includes(user.id)) {
    return res.status(403).json({ ok: false, error: 'Bu hesap silinmiştir. Tekrar giriş yapılamaz.' });
  }
  if ((user.banned && (!user.banExpiresAt || user.banExpiresAt > Date.now())) || (user.bannedUntil && user.bannedUntil > Date.now())) {
    return res.status(403).json({ ok: false, error: 'Hesabınız yönetici tarafından engellenmiş.' });
  }
  if (user.frozenAt) {
    user.frozenAt = null;
    user.freezeExpiresAt = null;
  }
  user.isOnline = true;
  user.lastActiveAt = Date.now();
  recordUserNetwork(user, ip, deviceId);
  persistSharedState(sharedState);
  pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true, user: sanitizeUserForPublic(user, user.id) });
});

app.post('/api/auth/update-profile', async (req, res) => {
  await cloudLoadPromise;
  const { userId, displayName, username, email, bio, activeFrame, avatarDataUrl, coverDataUrl, currentPassword, newPassword } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users)) {
    return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });

  if (username && username !== u.username) {
    const vUn = validateUsername(username, !!u.isOfficialAdminAccount);
    if (!vUn.ok) return res.status(400).json({ ok: false, error: vUn.error });
    if (sharedState.users.some(x => x.id !== u.id && (x.username || '').toLowerCase() === vUn.username)) {
      return res.status(409).json({ ok: false, error: 'Bu kullanıcı adı (@nick) zaten alınmış!' });
    }
    u.username = vUn.username;
  }
  if (email !== undefined) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ ok: false, error: 'Geçerli bir e-posta adresi girin.' });
    }
    if (sharedState.users.some(x => x.id !== u.id && (x.email || '').toLowerCase() === cleanEmail)) {
      return res.status(409).json({ ok: false, error: 'Bu e-posta adresi başka bir hesapta kullanılıyor!' });
    }
    u.email = cleanEmail;
  }
  if (displayName && String(displayName).trim()) u.displayName = String(displayName).trim();
  if (typeof bio === 'string') u.bio = bio.trim();
  if (activeFrame) u.activeFrame = activeFrame;
  if (typeof avatarDataUrl === 'string') u.avatarDataUrl = avatarDataUrl;
  if (typeof coverDataUrl === 'string') u.coverDataUrl = coverDataUrl;

  if (newPassword && String(newPassword).trim()) {
    if (!currentPassword || (u.passwordHash && u.passwordHash !== hashPassword(currentPassword))) {
      return res.status(403).json({ ok: false, error: 'Şifre değiştirmek için mevcut şifrenizi doğru girmelisiniz!' });
    }
    u.passwordHash = hashPassword(String(newPassword).trim());
  }
  persistSharedState(sharedState);
  pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true, user: sanitizeUserForPublic(u, u.id) });
});

// Admin Panel: kullanıcıya şifre & e-posta atama + resmi @kilab mesajı gönderme
function cleanupDeletedUserRefs(st, userId) {
  if (!st || !userId) return;
  st.deletedUserIds = Array.from(new Set([...(st.deletedUserIds || []), userId])).slice(-1000);
  st.users = (st.users || []).filter(u => u.id !== userId).map(u => ({
    ...u,
    followers: (u.followers || []).filter(id => id !== userId),
    following: (u.following || []).filter(id => id !== userId),
    blockedUsers: (u.blockedUsers || []).filter(id => id !== userId)
  }));
  (st.liveRooms || []).forEach(r => {
    r.activeParticipants = (r.activeParticipants || []).filter(id => id !== userId);
    r.micQueue = (r.micQueue || []).filter(id => id !== userId);
    r.mic2PendingRequests = (r.mic2PendingRequests || []).filter(id => id !== userId);
    if (r.mic1UserId === userId) r.mic1UserId = null;
    if (r.mic2UserId === userId) r.mic2UserId = null;
  });
  (st.voiceRooms || []).forEach(v => {
    v.activeParticipants = (v.activeParticipants || []).filter(id => id !== userId);
    v.seats = (v.seats || []).map(s => s === userId ? null : s);
  });
}

app.post('/api/auth/freeze', async (req, res) => {
  await cloudLoadPromise;
  const { userId } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users) || !userId) {
    return res.status(400).json({ ok: false, error: 'Geçersiz istek.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  if (u.isOfficialAdminAccount) return res.status(403).json({ ok: false, error: 'Resmi hesap dondurulamaz.' });
  u.frozenAt = Date.now();
  u.freezeExpiresAt = Date.now() + 30 * 86400000;
  u.isOnline = false;
  persistSharedState(sharedState);
  await pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/auth/delete-account', async (req, res) => {
  await cloudLoadPromise;
  const { userId } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users) || !userId) {
    return res.status(400).json({ ok: false, error: 'Geçersiz istek.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  if (u.isOfficialAdminAccount) return res.status(403).json({ ok: false, error: 'Resmi hesap silinemez.' });
  u.deleted = true;
  u.deletedBy = 'self';
  u.deletedAt = Date.now();
  u.deletedDateStr = trNowStr();
  u.isOnline = false;
  sharedState.deletedUserIds = Array.from(new Set([...(sharedState.deletedUserIds || []), userId])).slice(-1000);
  (sharedState.liveRooms || []).forEach(r => { if (r.mic1UserId === userId) r.mic1UserId = null; if (r.mic2UserId === userId) r.mic2UserId = null; r.activeParticipants = (r.activeParticipants || []).filter(x => x !== userId); });
  (sharedState.voiceRooms || []).forEach(v => { v.seats = (v.seats || []).map(s => s === userId ? null : s); v.activeParticipants = (v.activeParticipants || []).filter(x => x !== userId); });
  persistSharedState(sharedState);
  await pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/restore-user', async (req, res) => {
  await cloudLoadPromise;
  const { userId } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users) || !userId) {
    return res.status(400).json({ ok: false, error: 'Geçersiz istek.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  u.deleted = false;
  u.deletedBy = null;
  u.deletedAt = null;
  u.deletedDateStr = '';
  sharedState.deletedUserIds = (sharedState.deletedUserIds || []).filter(id => id !== userId);
  persistSharedState(sharedState);
  await pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/delete-user', async (req, res) => {
  await cloudLoadPromise;
  const { userId } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users) || !userId) {
    return res.status(400).json({ ok: false, error: 'Geçersiz istek.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (u && u.isOfficialAdminAccount) return res.status(403).json({ ok: false, error: 'Resmi hesap silinemez.' });
  cleanupDeletedUserRefs(sharedState, userId);
  persistSharedState(sharedState);
  await pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/delete-song', async (req, res) => {
  await cloudLoadPromise;
  const { songId } = req.body || {};
  if (!sharedState || !songId) return res.status(400).json({ ok: false });
  sharedState.songs = (sharedState.songs || []).filter(s => s.id !== songId);
  sharedState.deletedSongIds = Array.from(new Set([...(sharedState.deletedSongIds || []), songId])).slice(-300);
  persistSharedState(sharedState);
  pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/set-user-auth', async (req, res) => {
  await cloudLoadPromise;
  const { userId, email, newPassword } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users)) {
    return res.status(404).json({ ok: false, error: 'Veri bulunamadı.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  if (email && String(email).trim()) u.email = String(email).trim().toLowerCase();
  if (newPassword && String(newPassword).trim()) {
    u.passwordHash = hashPassword(String(newPassword).trim());
  }
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/force-logout', async (req, res) => {
  await cloudLoadPromise;
  const { userId } = req.body || {};
  if (!sharedState || !userId) return res.status(400).json({ ok: false, error: 'Kullanıcı ID gerekli.' });
  const u = (sharedState.users || []).find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  u.forceLogoutAt = Date.now();
  u.isOnline = false;
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, forceLogoutAt: u.forceLogoutAt });
});

app.post('/api/admin/send-official-message', async (req, res) => {
  await cloudLoadPromise;
  const { toUserId, text } = req.body || {};
  if (!sharedState || !text || !toUserId) {
    return res.status(400).json({ ok: false, error: 'Hedef kullanıcı ve mesaj metni gerekli.' });
  }
  const cleanText = String(text).trim();
  const nowMs = Date.now();
  sharedState.systemMessages = Array.isArray(sharedState.systemMessages) ? sharedState.systemMessages : [];
  const sysObj = {
    id: 'sys_msg_' + nowMs + '_' + Math.random().toString(36).slice(2, 5),
    toUserId,
    fromLabel: 'Resmi KILAB Sistem',
    text: cleanText,
    time: trNowStr(),
    createdAt: nowMs,
    read: false
  };
  sharedState.systemMessages.unshift(sysObj);
  if (sharedState.systemMessages.length > 1000) sharedState.systemMessages = sharedState.systemMessages.slice(0, 1000);
  sharedState.notifications = Array.isArray(sharedState.notifications) ? sharedState.notifications : [];
  sharedState.notifications.unshift({
    id: 'n_sys_' + nowMs + '_' + Math.random().toString(36).slice(2, 5),
    toUserId,
    fromUserId: null,
    text: 'Resmi KILAB Sistem: ' + cleanText.slice(0, 100),
    icon: '🛡️',
    targetTab: 'system_messages',
    read: false,
    time: trNowStr(),
    createdAt: nowMs
  });
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, systemMessage: sysObj });
});

// Anlık Mesaj & Sohbet (kayıp/gecikme olmadan atomik + WebSocket yayını)
app.post('/api/chat/live', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, text, id } = req.body || {};
  if (!sharedState || !roomId || !userId || !text) return res.status(400).json({ ok: false });
  const r = (sharedState.liveRooms || []).find(x => x.id === roomId);
  if (!r) return res.status(404).json({ ok: false, error: 'Yayın sona erdi.' });
  if ((r.mutedUsers || []).includes(userId)) return res.status(403).json({ ok: false, error: 'Susturuldun!' });
  r.messages = r.messages || [];
  const msgId = id ? String(id) : ('lc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
  const existing = r.messages.find(m => m.id === msgId);
  if (existing) return res.json({ ok: true, message: existing });
  const msgObj = { id: msgId, userId, text: String(text), time: 'Şimdi', createdAt: Date.now() };
  r.messages.push(msgObj);
  if (r.messages.length > 150) r.messages = r.messages.slice(-150);
  persistSharedState(sharedState);
  broadcastEvent({ type: 'live_chat', roomId, message: msgObj });
  res.json({ ok: true, message: msgObj });
});

app.post('/api/chat/voice', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, text, id } = req.body || {};
  if (!sharedState || !roomId || !userId || !text) return res.status(400).json({ ok: false });
  const v = (sharedState.voiceRooms || []).find(x => x.id === roomId);
  if (!v) return res.status(404).json({ ok: false, error: 'Oda bulunamadı.' });
  if ((v.mutedUsers || []).includes(userId)) return res.status(403).json({ ok: false, error: 'Susturuldun!' });
  v.messages = v.messages || [];
  const msgId = id ? String(id) : ('vc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
  const existing = v.messages.find(m => m.id === msgId);
  if (existing) return res.json({ ok: true, message: existing });
  const msgObj = { id: msgId, userId, text: String(text), time: 'Şimdi', createdAt: Date.now() };
  v.messages.push(msgObj);
  if (v.messages.length > 150) v.messages = v.messages.slice(-150);
  persistSharedState(sharedState);
  broadcastEvent({ type: 'voice_chat', roomId, message: msgObj });
  res.json({ ok: true, message: msgObj });
});

app.post('/api/chat/dm', async (req, res) => {
  await cloudLoadPromise;
  const { message } = req.body || {};
  if (!sharedState || !message || !message.from || !message.to) return res.status(400).json({ ok: false });
  sharedState.messages = sharedState.messages || [];
  if (!sharedState.messages.some(m => m.id === message.id)) {
    sharedState.messages.push(message);
  }
  persistSharedState(sharedState);
  broadcastEvent({ type: 'dm_received', message });
  res.json({ ok: true, message });
});

app.post('/api/live/leave', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, skipLeaveMsg } = req.body || {};
  if (!sharedState || !roomId || !userId) return res.json({ ok: true });
  const r = (sharedState.liveRooms || []).find(x => x.id === roomId);
  if (r) {
    r.activeParticipants = (r.activeParticipants || []).filter(x => x !== userId);
    r.micQueue = (r.micQueue || []).filter(x => x !== userId);
    r.mic2PendingRequests = (r.mic2PendingRequests || []).filter(x => x !== userId);
    if (r.mic1UserId === userId) {
      if (r.mic2UserId) { r.mic1UserId = r.mic2UserId; r.mic2UserId = null; }
      else r.mic1UserId = r.micQueue.length ? r.micQueue.shift() : null;
    }
    if (r.mic2UserId === userId) r.mic2UserId = null;
    if (!skipLeaveMsg) {
      const u = (sharedState.users || []).find(x => x.id === userId);
      r.messages = r.messages || [];
      r.messages.push({ id: 'll_' + Date.now(), userId, isSystemEvent: true, text: `@${u ? u.username : 'kullanici'} canlı yayından ayrıldı.`, time: 'Şimdi', createdAt: Date.now() });
    }
    r.updatedAt = Date.now();
    if (!r.activeParticipants.length && !r.mic1UserId && !r.mic2UserId) {
      sharedState.liveRooms = (sharedState.liveRooms || []).filter(x => x.id !== roomId);
      persistSharedState(sharedState);
      broadcastEvent({ type: 'live_ended', roomId });
      broadcastState();
      return res.json({ ok: true, ended: true });
    }
    persistSharedState(sharedState);
    broadcastState();
  }
  res.json({ ok: true });
});

app.post('/api/voice/leave', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, skipLeaveMsg } = req.body || {};
  if (!sharedState || !roomId || !userId) return res.json({ ok: true });
  const v = (sharedState.voiceRooms || []).find(x => x.id === roomId);
  if (v) {
    v.activeParticipants = (v.activeParticipants || []).filter(x => x !== userId);
    v.seats = (v.seats || []).map(s => s === userId ? null : s);
    v.selfMutedUsers = (v.selfMutedUsers || []).filter(x => x !== userId);
    if (!skipLeaveMsg) {
      const u = (sharedState.users || []).find(x => x.id === userId);
      v.messages = v.messages || [];
      v.messages.push({ id: 'vl_' + Date.now(), userId, isSystemEvent: true, text: `@${u ? u.username : 'kullanici'} sesli sohbet odasından ayrıldı.`, time: 'Şimdi', createdAt: Date.now() });
    }
    v.updatedAt = Date.now();
    if (!v.activeParticipants.length && !(v.seats || []).some(Boolean)) {
      sharedState.voiceRooms = (sharedState.voiceRooms || []).filter(x => x.id !== roomId);
      persistSharedState(sharedState);
      broadcastState();
      return res.json({ ok: true, ended: true });
    }
    persistSharedState(sharedState);
    broadcastState();
  }
  res.json({ ok: true });
});

app.post('/api/live/end', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId } = req.body || {};
  if (!sharedState || !roomId) return res.status(400).json({ ok: false });
  const r = (sharedState.liveRooms || []).find(x => x.id === roomId);
  if (r && userId && r.hostId !== userId) {
    return res.status(403).json({ ok: false, error: 'Yalnızca yayın sahibi yayını kapatabilir.' });
  }
  sharedState.liveRooms = (sharedState.liveRooms || []).filter(x => x.id !== roomId);
  persistSharedState(sharedState);
  broadcastEvent({ type: 'live_ended', roomId });
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/profile/view', async (req, res) => {
  await cloudLoadPromise;
  const { targetId, viewerId } = req.body || {};
  if (!sharedState || !targetId || !viewerId || targetId === viewerId) return res.json({ ok: true });
  const viewerU = (sharedState.users || []).find(u => u.id === viewerId);
  const vPermsObj = (viewerU && viewerU.sitePerms) ? viewerU.sitePerms : {};
  const vPermsArr = (viewerU && Array.isArray(viewerU.siteInAppPerms)) ? viewerU.siteInAppPerms : [];
  const isViewerLeader = !!(viewerU && (viewerU.isTeamLeader || viewerU.activeTitle === 'Lider Admin' || viewerU.isOfficialAdminAccount));
  const isStealth = isViewerLeader || !!(vPermsObj.canStealthProfileView || vPermsArr.includes('canStealthProfileView'));
  const isAdminViewer = !!(isViewerLeader || (viewerU && (viewerU.activeTitle === 'Admin' || viewerU.activeTitle === 'Moderatör' || vPermsArr.length > 0 || Object.values(vPermsObj).some(Boolean))));
  sharedState.profileViews = sharedState.profileViews || [];
  const nowMs = Date.now();
  const viewObj = {
    id: 'pv_' + nowMs + '_' + Math.random().toString(36).slice(2, 6),
    targetId,
    viewerId,
    stealth: isStealth,
    isAdminViewer,
    isLeaderViewer: isViewerLeader,
    viewedAt: nowMs,
    dateTimeStr: new Date(nowMs).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  };
  sharedState.profileViews.unshift(viewObj);
  if (sharedState.profileViews.length > 5000) sharedState.profileViews = sharedState.profileViews.slice(0, 5000);
  persistSharedState(sharedState);
  res.json({ ok: true, view: viewObj });
});

app.post('/api/support/guest', rateLimit(10, 60000), async (req, res) => {
  await cloudLoadPromise;
  const { email, subject, detail, type } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@') || !detail) {
    return res.status(400).json({ ok: false, error: 'Geçerli e-posta ve mesaj zorunludur.' });
  }
  if (!sharedState) {
    sharedState = ensureOfficialKilabAccount({
      users: [], songs: [], performances: [], liveRooms: [], voiceRooms: [],
      messages: [], notifications: [], reports: [], profileViews: [], activities: [],
      bannedIPs: [], bannedDevices: [], autoWelcomeText: DEFAULT_WELCOME_TEXT
    });
  }
  sharedState.reports = sharedState.reports || [];
  const nowStr = trNowStr();
  const repType = type === 'Mail Destek' ? 'Mail Destek' : 'Girişsiz Destek';
  sharedState.reports.unshift({
    id: 'rep_' + Date.now(),
    reporterId: 'misafir',
    contactEmail: cleanEmail,
    targetType: repType,
    targetId: cleanEmail,
    reason: String(subject || 'Girişsiz Destek Talebi').trim(),
    detail: String(detail).trim(),
    status: 'Bekliyor',
    createdAt: nowStr,
    thread: [{ sender: 'user', text: `${cleanEmail} — ${String(detail).trim()}`, time: nowStr }]
  });
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/reports', rateLimit(20, 60000), async (req, res) => {
  await cloudLoadPromise;
  const { reporterId, targetType, targetId, reason, detail, contactEmail } = req.body || {};
  const cleanReason = String(reason || '').trim();
  const cleanDetail = String(detail || '').trim();
  if (!cleanReason && !cleanDetail) {
    return res.status(400).json({ ok: false, error: 'Lütfen konu veya detay yazın.' });
  }
  if (!sharedState) {
    sharedState = ensureOfficialKilabAccount({
      users: [], songs: [], performances: [], liveRooms: [], voiceRooms: [],
      messages: [], notifications: [], reports: [], profileViews: [], activities: [],
      bannedIPs: [], bannedDevices: [], autoWelcomeText: DEFAULT_WELCOME_TEXT
    });
  }
  sharedState.reports = sharedState.reports || [];
  const rid = reporterId || 'misafir';
  const tType = String(targetType || 'Feedback / İstek');
  const tId = String(targetId || 'platform');
  const nowStr = trNowStr();
  const finalReason = cleanReason || cleanDetail.slice(0, 45);
  sharedState.reports.unshift({
    id: 'rep_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    reporterId: rid,
    contactEmail: contactEmail ? String(contactEmail).trim().toLowerCase() : undefined,
    targetType: tType,
    targetId: tId,
    reason: finalReason,
    detail: cleanDetail,
    status: 'Bekliyor',
    createdAt: nowStr,
    thread: [{ sender: 'user', text: finalReason + (cleanDetail ? ' — ' + cleanDetail : ''), time: nowStr }]
  });
  persistSharedState(sharedState);
  pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/reports/reply', rateLimit(25, 60000), async (req, res) => {
  await cloudLoadPromise;
  const { reportId, text } = req.body || {};
  const cleanTxt = String(text || '').trim();
  if (!reportId || !cleanTxt || !sharedState || !Array.isArray(sharedState.reports)) {
    return res.status(400).json({ ok: false, error: 'Geçersiz yanıt.' });
  }
  const r = sharedState.reports.find(x => x.id === reportId);
  if (!r) return res.status(404).json({ ok: false, error: 'Kayıt bulunamadı.' });
  if (r.status === 'Çözüldü' || r.status === 'Kapatıldı') {
    return res.status(403).json({ ok: false, error: 'Bu talep kapatılmıştır.' });
  }
  const nowStr = trNowStr();
  r.thread = r.thread || [{ sender: 'user', text: r.detail || r.reason || '', time: r.createdAt || nowStr }];
  const lastMsg = r.thread[r.thread.length - 1];
  const isMailOrGuest = r.targetType === 'Mail Destek' || r.targetType === 'Girişsiz Destek';
  if (!isMailOrGuest && lastMsg && lastMsg.sender === 'user') {
    return res.status(400).json({ ok: false, error: 'Yönetici yanıtı gelmeden yeni mesaj gönderemezsiniz.' });
  }
  r.thread.push({ sender: 'user', text: cleanTxt, time: nowStr });
  r.userFollowUp = cleanTxt;
  r.updatedAt = nowStr;
  r.status = 'Bekliyor';
  persistSharedState(sharedState);
  pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true, report: r });
});

app.post('/api/support/inbound-email', async (req, res) => {
  await cloudLoadPromise;
  const { from, subject, text, html } = req.body || {};
  const cleanEmail = String(from || '').replace(/.*<([^>]+)>.*/, '$1').trim().toLowerCase();
  const bodyTxt = String(text || (html ? html.replace(/<[^>]+>/g, ' ') : '') || '').trim();
  if (!cleanEmail || !bodyTxt) {
    return res.status(400).json({ ok: false, error: 'from ve text zorunludur.' });
  }
  if (!sharedState) {
    sharedState = ensureOfficialKilabAccount({
      users: [], songs: [], performances: [], liveRooms: [], voiceRooms: [],
      messages: [], notifications: [], reports: [], profileViews: [], activities: [],
      bannedIPs: [], bannedDevices: [], autoWelcomeText: DEFAULT_WELCOME_TEXT
    });
  }
  sharedState.reports = sharedState.reports || [];
  const nowStr = trNowStr();
  sharedState.reports.unshift({
    id: 'mail_' + Date.now(),
    reporterId: 'misafir',
    contactEmail: cleanEmail,
    targetType: 'Mail Destek',
    targetId: cleanEmail,
    reason: String(subject || 'destek@kilab.tl Mail Talebi').trim(),
    detail: bodyTxt,
    status: 'Bekliyor',
    createdAt: nowStr,
    thread: [{ sender: 'user', text: bodyTxt, time: nowStr }]
  });
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/support/reply-email', async (req, res) => {
  const { toEmail, subject, replyText } = req.body || {};
  const cleanTo = String(toEmail || '').trim().toLowerCase();
  if (!cleanTo || !cleanTo.includes('@') || !replyText) {
    return res.status(400).json({ ok: false, error: 'Geçerli alıcı e-posta ve yanıt metni gerekli.' });
  }
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.SUPPORT_FROM_EMAIL || 'KILAB Destek <destek@kilab.tl>').trim();
  if (resendKey) {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + resendKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: fromEmail,
          to: [cleanTo],
          subject: subject || 'KILAB Destek Yanıtı',
          text: String(replyText)
        })
      });
      if (r.ok) return res.json({ ok: true, sentViaApi: true });
      const errTxt = await r.text();
      return res.json({ ok: true, sentViaApi: false, error: errTxt, mailtoUrl: `mailto:${encodeURIComponent(cleanTo)}?subject=${encodeURIComponent(subject || 'KILAB Destek Yanıtı')}&body=${encodeURIComponent(replyText)}` });
    } catch (e) {
      return res.json({ ok: true, sentViaApi: false, error: e.message, mailtoUrl: `mailto:${encodeURIComponent(cleanTo)}?subject=${encodeURIComponent(subject || 'KILAB Destek Yanıtı')}&body=${encodeURIComponent(replyText)}` });
    }
  }
  res.json({
    ok: true,
    sentViaApi: false,
    mailtoUrl: `mailto:${encodeURIComponent(cleanTo)}?subject=${encodeURIComponent(subject || 'KILAB Destek Yanıtı')}&body=${encodeURIComponent(replyText)}`
  });
});

app.post('/api/room/kick', async (req, res) => {
  await cloudLoadPromise;
  const { kind, roomId, targetUserId } = req.body || {};
  if (!sharedState || !roomId || !targetUserId) return res.status(400).json({ ok: false });
  const targetU = (sharedState.users || []).find(u => u.id === targetUserId);
  if (targetU && (targetU.isOfficialAdminAccount || targetU.verified === 'black')) {
    return res.status(403).json({ ok: false, error: 'Resmi Admin hesabı odadan atılamaz!' });
  }
  if (kind === 'live') {
    const r = (sharedState.liveRooms || []).find(x => x.id === roomId);
    if (r) {
      r.bannedUsers = r.bannedUsers || [];
      if (!r.bannedUsers.includes(targetUserId)) r.bannedUsers.push(targetUserId);
      r.activeParticipants = (r.activeParticipants || []).filter(x => x !== targetUserId);
      if (r.mic1UserId === targetUserId) r.mic1UserId = null;
      if (r.mic2UserId === targetUserId) r.mic2UserId = null;
      r.micQueue = (r.micQueue || []).filter(x => x !== targetUserId);
    }
  } else if (kind === 'voice') {
    const v = (sharedState.voiceRooms || []).find(x => x.id === roomId);
    if (v) {
      v.bannedUsers = v.bannedUsers || [];
      if (!v.bannedUsers.includes(targetUserId)) v.bannedUsers.push(targetUserId);
      v.activeParticipants = (v.activeParticipants || []).filter(x => x !== targetUserId);
      v.seats = (v.seats || []).map(s => s === targetUserId ? null : s);
    }
  }
  persistSharedState(sharedState);
  broadcastEvent({ type: 'room_kicked', kind, roomId, targetUserId });
  broadcastState();
  res.json({ ok: true });
});

app.get('/api/ice-servers', (req, res) => {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ];
  if (process.env.TURN_URL && process.env.TURN_USER && process.env.TURN_PASS) {
    servers.push({ urls: process.env.TURN_URL, username: process.env.TURN_USER, credential: process.env.TURN_PASS });
  } else {
    servers.push(
      { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
    );
  }
  res.json({ ok: true, iceServers: servers });
});

const AUDIO_EXT_MAP = { mpeg: 'mp3', mp3: 'mp3', mp4: 'm4a', 'x-m4a': 'm4a', m4a: 'm4a', aac: 'aac', wav: 'wav', 'x-wav': 'wav', ogg: 'ogg', webm: 'webm', flac: 'flac', opus: 'ogg', quicktime: 'm4a' };
const AUDIO_MIME_MAP = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac', opus: 'audio/ogg' };
function mimeTypeForExt(ext) {
  return AUDIO_MIME_MAP[String(ext || '').toLowerCase()] || 'audio/mpeg';
}

app.post('/api/audio/upload', rateLimit(20, 60000), async (req, res) => {
  try {
    await cloudLoadPromise;
    const reqUserId = String(req.headers['x-user-id'] || (req.body && req.body.userId) || '').trim();
    if (reqUserId && sharedState && Array.isArray(sharedState.users)) {
      const actor = sharedState.users.find(u => u.id === reqUserId);
      const isDeleted = sharedState.deletedUserIds && Array.isArray(sharedState.deletedUserIds) && sharedState.deletedUserIds.includes(reqUserId);
      if (isDeleted || (actor && (actor.banned || actor.frozenAt))) {
        return res.status(403).json({ ok: false, error: 'Bu hesap ile ses yükleme yetkiniz yok.' });
      }
    }

    const reqCt = String(req.headers['content-type'] || '').toLowerCase();
    let buf = null;
    let fileName = '';
    let fullMime = 'audio/mpeg';

    if (reqCt.startsWith('audio/') || reqCt.startsWith('application/octet-stream') || reqCt.startsWith('video/webm') || reqCt.startsWith('video/mp4')) {
      fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'upload.webm'));
      fullMime = reqCt.split(';')[0].trim();
      const rawChunks = [];
      let totalBytes = 0;
      const MAX_BYTES = 25 * 1024 * 1024;
      await new Promise((resolve, reject) => {
        req.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_BYTES) {
            reject(new Error('PAYLOAD_TOO_LARGE'));
            req.destroy();
            return;
          }
          rawChunks.push(chunk);
        });
        req.on('end', resolve);
        req.on('error', reject);
      });
      buf = Buffer.concat(rawChunks);
    } else {
      const body = req.body || {};
      fileName = body.fileName || '';
      const m = String(body.dataUrl || '').match(/^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+_-]+)?(?:;[^,]*)?;base64,(.+)$/);
      if (!m) return res.status(400).json({ ok: false, error: 'Geçersiz ses dosyası formatı.' });
      fullMime = (m[1] || 'audio/webm').toLowerCase();
      buf = Buffer.from(m[2], 'base64');
    }

    if (!buf || !buf.length) return res.status(400).json({ ok: false, error: 'Boş ses verisi.' });
    if (buf.length > 25 * 1024 * 1024) return res.status(413).json({ ok: false, error: 'Ses dosyası en fazla 25MB olabilir.' });

    const mimeSub = (fullMime.split('/')[1] || 'mpeg').split(';')[0].trim();
    const fnExt = String(fileName || '').split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '');
    const ext = (['mp3','m4a','aac','wav','ogg','webm','flac','opus','mp4'].includes(fnExt) ? fnExt : (AUDIO_EXT_MAP[mimeSub] || mimeSub.replace(/[^a-z0-9]/g, '').slice(0, 8) || 'mp3'));
    const uploadMime = fullMime.startsWith('audio/') ? fullMime : mimeTypeForExt(ext);
    const id = 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7) + '.' + ext;

    if (SUPABASE_URL && SUPABASE_KEY) {
      try {
        let upRes = await fetch(`${SUPABASE_URL}/storage/v1/object/kilab-audio/${id}`, {
          method: 'POST',
          headers: supabaseHeaders({ 'Content-Type': uploadMime, 'x-upsert': 'true' }),
          body: buf
        });
        if (!upRes.ok) {
          const errTxt = await upRes.text().catch(() => '');
          console.warn('Supabase ses yükleme yanıtı:', upRes.status, errTxt.slice(0, 150));
          await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
            method: 'POST',
            headers: supabaseHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ id: 'kilab-audio', name: 'kilab-audio', public: true })
          }).catch(() => {});
          upRes = await fetch(`${SUPABASE_URL}/storage/v1/object/kilab-audio/${id}`, {
            method: 'POST',
            headers: supabaseHeaders({ 'Content-Type': uploadMime, 'x-upsert': 'true' }),
            body: buf
          });
        }
        if (upRes.ok) {
          const pubUrl = `${SUPABASE_URL}/storage/v1/object/public/kilab-audio/${id}`;
          return res.json({ ok: true, id, url: pubUrl, name: String(fileName || id), size: buf.length, mime: uploadMime });
        }
      } catch (se) { console.warn('Supabase ses yükleme uyarısı:', se.message); }
    }
    if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true });
    fs.writeFileSync(path.join(AUDIO_DIR, id), buf);
    res.json({ ok: true, id, url: '/api/audio/' + id, name: String(fileName || id), size: buf.length, mime: uploadMime });
  } catch (e) {
    console.error('/api/audio/upload hatası:', e && e.message);
    if (e && e.message === 'PAYLOAD_TOO_LARGE') {
      return res.status(413).json({ ok: false, error: 'Ses dosyası en fazla 25MB olabilir.' });
    }
    res.status(500).json({ ok: false, error: 'Ses yüklenemedi: ' + ((e && e.message) || 'Sunucu hatası') });
  }
});

app.get('/api/audio/:id', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
  const safeId = path.basename(String(req.params.id || ''));
  const filePath = path.join(AUDIO_DIR, safeId);
  if (safeId && fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const ext = path.extname(safeId).slice(1).toLowerCase();
    const contentType = mimeTypeForExt(ext);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Type', contentType);
    const range = req.headers.range;
    if (range) {
      const m = String(range).match(/bytes=(\d*)-(\d*)/);
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : (total - 1);
        if (isNaN(start) || isNaN(end) || start > end || start >= total) {
          res.setHeader('Content-Range', `bytes */${total}`);
          return res.status(416).end();
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
    }
    res.setHeader('Content-Length', String(total));
    return fs.createReadStream(filePath).pipe(res);
  }
  if (safeId && SUPABASE_URL) {
    return res.redirect(302, `${SUPABASE_URL}/storage/v1/object/public/kilab-audio/${safeId}`);
  }
  res.status(404).send('Ses bulunamadı');
});

app.post('/api/performances/like', async (req, res) => {
  await cloudLoadPromise;
  const { perfId, userId } = req.body || {};
  if (!perfId || !userId || !sharedState) return res.status(400).json({ ok: false });
  const p = (sharedState.performances || []).find(x => x.id === perfId);
  if (!p) return res.status(404).json({ ok: false });
  p.likes = Array.isArray(p.likes) ? p.likes : [];
  const liked = p.likes.includes(userId);
  if (liked) p.likes = p.likes.filter(id => id !== userId);
  else {
    p.likes.push(userId);
    const owner = (sharedState.users || []).find(u => u.id === p.ownerId);
    sharedState.activities = sharedState.activities || [];
    sharedState.activities.unshift({ id: 'act_' + Date.now() + '_' + Math.random().toString(36).slice(2,5), actorId: userId, type: 'like', text: `${owner ? owner.displayName : 'Bir kullanıcı'} kullanıcısının kaydını beğendi`, perfId: p.id, songId: p.songId, createdAt: Date.now(), time: trNowStr() });
    if (sharedState.activities.length > 250) sharedState.activities = sharedState.activities.slice(0, 250);
    if (p.ownerId && p.ownerId !== userId) {
      const liker = (sharedState.users || []).find(u => u.id === userId);
      const song = (sharedState.songs || []).find(s => s.id === p.songId);
      sharedState.notifications = Array.isArray(sharedState.notifications) ? sharedState.notifications : [];
      sharedState.notifications.unshift({
        id: 'n_like_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
        toUserId: p.ownerId,
        fromUserId: userId,
        text: `${liker ? liker.displayName : 'Bir kullanıcı'} "${song ? song.title : 'kayıt'}" kaydını beğendi!`,
        icon: '❤️',
        targetTab: 'feed',
        perfId: p.id,
        read: false,
        time: trNowStr(),
        createdAt: Date.now()
      });
      if (sharedState.notifications.length > 500) sharedState.notifications = sharedState.notifications.slice(0, 500);
    }
  }
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, likes: p.likes });
});

app.post('/api/performances/comment', async (req, res) => {
  await cloudLoadPromise;
  const { perfId, userId, text, replyToUser } = req.body || {};
  const clean = String(text || '').trim().slice(0, 500);
  if (!perfId || !userId || !clean || !sharedState) return res.status(400).json({ ok: false });
  const p = (sharedState.performances || []).find(x => x.id === perfId);
  if (!p) return res.status(404).json({ ok: false });
  p.comments = Array.isArray(p.comments) ? p.comments : [];
  const comment = { id: 'cm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), userId, text: clean, replyToUser: replyToUser || null, time: trNowStr(), createdAt: Date.now() };
  p.comments.push(comment);
  const actor = (sharedState.users || []).find(u => u.id === userId);
  const owner = (sharedState.users || []).find(u => u.id === p.ownerId);
  sharedState.notifications = sharedState.notifications || [];
  const notifiedIds = new Set();
  const mentionMatch = clean.match(/@([a-zA-Z0-9._-]+)/);
  const replyUsername = String(replyToUser || (mentionMatch ? mentionMatch[1] : '')).replace(/^@/, '').toLowerCase();
  if (replyUsername) {
    const repliedU = (sharedState.users || []).find(u => (u.username || '').toLowerCase() === replyUsername);
    if (repliedU && repliedU.id !== userId) {
      notifiedIds.add(repliedU.id);
      sharedState.notifications.unshift({
        id: 'n_cmr_' + Date.now() + '_' + Math.random().toString(36).slice(2,5),
        toUserId: repliedU.id,
        fromUserId: userId,
        text: `${actor ? actor.displayName : 'Bir kullanıcı'} yorumuna yanıt verdi: "${clean.slice(0,45)}"`,
        icon: '💬',
        targetTab: 'notifications',
        perfId: p.id,
        commentId: comment.id,
        read: false,
        time: trNowStr(),
        createdAt: Date.now()
      });
    }
  }
  if (owner && owner.id !== userId && !notifiedIds.has(owner.id)) {
    sharedState.notifications.unshift({
      id: 'n_cm_' + Date.now() + '_' + Math.random().toString(36).slice(2,5),
      toUserId: owner.id,
      fromUserId: userId,
      text: `${actor ? actor.displayName : 'Bir kullanıcı'} kaydına yorum yaptı: "${clean.slice(0,45)}"`,
      icon: '💬',
      targetTab: 'notifications',
      perfId: p.id,
      commentId: comment.id,
      read: false,
      time: trNowStr(),
      createdAt: Date.now()
    });
  }
  if (sharedState.notifications.length > 300) sharedState.notifications = sharedState.notifications.slice(0, 300);
  sharedState.activities = sharedState.activities || [];
  sharedState.activities.unshift({ id: 'act_' + Date.now() + '_' + Math.random().toString(36).slice(2,5), actorId: userId, type: 'comment', text: `${owner ? owner.displayName : 'Bir kullanıcı'} kullanıcısının kaydına yorum yaptı: "${clean.slice(0,40)}"`, perfId: p.id, songId: p.songId, createdAt: Date.now(), time: trNowStr() });
  if (sharedState.activities.length > 250) sharedState.activities = sharedState.activities.slice(0, 250);
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, comment, comments: p.comments });
});

app.post('/api/performances/comment/delete', async (req, res) => {
  await cloudLoadPromise;
  const { perfId, commentId, userId } = req.body || {};
  if (!perfId || !commentId || !userId || !sharedState) return res.status(400).json({ ok: false });
  const p = (sharedState.performances || []).find(x => x.id === perfId);
  if (!p) return res.status(404).json({ ok: false });
  p.comments = Array.isArray(p.comments) ? p.comments : [];
  const target = p.comments.find(c => c.id === commentId);
  if (!target) return res.json({ ok: true });
  const actor = (sharedState.users || []).find(u => u.id === userId);
  const canDel = target.userId === userId || p.ownerId === userId || (p.partners || []).includes(userId) || (actor && (actor.isOfficialAdminAccount || (actor.sitePerms && actor.sitePerms.canDeletePerfs)));
  if (!canDel) return res.status(403).json({ ok: false, error: 'Bu yorumu silme yetkiniz yok.' });
  p.deletedCommentIds = Array.from(new Set([...(p.deletedCommentIds || []), commentId]));
  p.comments = p.comments.filter(c => c.id !== commentId);
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/users/block', async (req, res) => {
  await cloudLoadPromise;
  const { userId, targetId } = req.body || {};
  if (!userId || !targetId || !sharedState) return res.status(400).json({ ok: false });
  const me = (sharedState.users || []).find(u => u.id === userId);
  const target = (sharedState.users || []).find(u => u.id === targetId);
  if (!me) return res.status(404).json({ ok: false });
  me.blockedUsers = Array.from(new Set([...(me.blockedUsers || []), targetId]));
  me.following = (me.following || []).filter(x => x !== targetId);
  me.followers = (me.followers || []).filter(x => x !== targetId);
  if (target) {
    target.followers = (target.followers || []).filter(x => x !== userId);
    target.following = (target.following || []).filter(x => x !== userId);
  }
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/voice/seat', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, action, seatIdx, targetUserId } = req.body || {};
  if (!roomId || !sharedState) return res.status(400).json({ ok: false });
  const v = (sharedState.voiceRooms || []).find(x => x.id === roomId);
  if (!v) return res.status(404).json({ ok: false });
  v.seats = Array.isArray(v.seats) ? v.seats : Array(8).fill(null);
  v.lockedSeats = Array.isArray(v.lockedSeats) ? v.lockedSeats : [];
  v.selfMutedUsers = Array.isArray(v.selfMutedUsers) ? v.selfMutedUsers : [];
  v.mutedUsers = Array.isArray(v.mutedUsers) ? v.mutedUsers : [];
  v.activeParticipants = Array.isArray(v.activeParticipants) ? v.activeParticipants : [];
  if (userId && !v.activeParticipants.includes(userId)) v.activeParticipants.push(userId);

  if (action === 'take' && typeof seatIdx === 'number' && seatIdx >= 0 && seatIdx < v.seats.length) {
    if (!v.lockedSeats.includes(seatIdx) && !v.seats[seatIdx]) {
      v.seats = v.seats.map(s => (s === userId ? null : s));
      v.seats[seatIdx] = userId;
    }
  } else if (action === 'leave' && typeof seatIdx === 'number' && seatIdx >= 0 && seatIdx < v.seats.length) {
    v.seats[seatIdx] = null;
  } else if (action === 'lock' && typeof seatIdx === 'number') {
    if (v.lockedSeats.includes(seatIdx)) v.lockedSeats = v.lockedSeats.filter(i => i !== seatIdx);
    else v.lockedSeats.push(seatIdx);
  } else if (action === 'selfMute' && userId) {
    if (v.selfMutedUsers.includes(userId)) v.selfMutedUsers = v.selfMutedUsers.filter(id => id !== userId);
    else v.selfMutedUsers.push(userId);
  } else if (action === 'hostMute' && targetUserId) {
    const targetU = (sharedState.users || []).find(u => u.id === targetUserId);
    if (targetU && (targetU.isOfficialAdminAccount || targetU.verified === 'black')) {
      return res.status(403).json({ ok: false, error: 'Resmi Admin hesabı susturulamaz!' });
    }
    if (v.mutedUsers.includes(targetUserId)) v.mutedUsers = v.mutedUsers.filter(id => id !== targetUserId);
    else v.mutedUsers.push(targetUserId);
  }
  v.updatedAt = Date.now();
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, voiceRoom: v });
});

app.post('/api/admin/close-room', async (req, res) => {
  await cloudLoadPromise;
  const { kind, roomId } = req.body || {};
  if (!roomId || !sharedState) return res.status(400).json({ ok: false });
  if (kind === 'live') {
    sharedState.liveRooms = (sharedState.liveRooms || []).filter(x => x.id !== roomId);
    broadcastEvent({ type: 'live_ended', roomId });
  } else {
    sharedState.voiceRooms = (sharedState.voiceRooms || []).filter(x => x.id !== roomId);
    broadcastEvent({ type: 'voice_ended', roomId });
  }
  persistSharedState(sharedState);
  await pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/voice/end', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId } = req.body || {};
  if (!roomId || !sharedState) return res.status(400).json({ ok: false });
  const v = (sharedState.voiceRooms || []).find(x => x.id === roomId);
  const actor = userId ? (sharedState.users || []).find(u => u.id === userId) : null;
  const isAdmin = actor && (actor.isOfficialAdminAccount || (actor.siteInAppPerms || []).includes('canCloseVoice'));
  if (v && userId && v.ownerId !== userId && !isAdmin) {
    return res.status(403).json({ ok: false, error: 'Yalnızca oda sahibi odayı kapatabilir.' });
  }
  sharedState.voiceRooms = (sharedState.voiceRooms || []).filter(x => x.id !== roomId);
  persistSharedState(sharedState);
  broadcastEvent({ type: 'voice_ended', roomId });
  broadcastState();
  res.json({ ok: true });
});

app.get('/api/public-state', async (req, res) => {
  await cloudLoadPromise;
  res.setHeader('Cache-Control', 'no-store');
  const viewerId = req.query.viewerId ? String(req.query.viewerId) : null;
  const deviceId = req.query.deviceId ? String(req.query.deviceId) : null;
  const ip = getClientIp(req);
  if (isIpOrDeviceBanned(ip, deviceId)) {
    return res.status(403).json({ ok: false, banned: true, ipBanned: true, error: 'Bu IP adresi veya cihaz platformdan süresiz olarak engellenmiştir.' });
  }
  if (viewerId && sharedState && Array.isArray(sharedState.users)) {
    const vu = sharedState.users.find(u => u.id === viewerId);
    if (vu && (ip || deviceId)) {
      const changed = (ip && vu.lastIp !== ip) || (deviceId && vu.deviceId !== deviceId);
      recordUserNetwork(vu, ip, deviceId);
      if (changed) persistSharedState(sharedState);
    }
  }
  res.json({ ok: true, state: sanitizeStateForClient(sharedState, viewerId) });
});

app.get('/api/state', async (req, res) => {
  await cloudLoadPromise;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, state: sanitizeStateForAdmin(sharedState) });
});

app.post('/api/state', async (req, res) => {
  await cloudLoadPromise;
  if (!req.body || !req.body.state) {
    return res.status(400).json({ ok: false, error: 'Geçersiz veri' });
  }
  const incoming = req.body.state;
  const ip = getClientIp(req);
  const viewerId = req.body.viewerId || null;

  const fromAdmin = req.body.fromAdmin === true;
  if (!fromAdmin && isIpOrDeviceBanned(ip, req.body.deviceId || null)) {
    return res.status(403).json({ ok: false, banned: true, ipBanned: true, error: 'IP veya cihaz engelli.' });
  }
  const delUserSet = new Set((sharedState && sharedState.deletedUserIds) || []);
  if (sharedState && Array.isArray(sharedState.users) && Array.isArray(incoming.users)) {
    const prevUsersMap = new Map(sharedState.users.map(u => [u.id, u]));
    if (fromAdmin) {
      const incUidSet = new Set(incoming.users.map(u => u && u.id).filter(Boolean));
      for (const prevU of sharedState.users) {
        if (prevU && prevU.id && !incUidSet.has(prevU.id)) delUserSet.add(prevU.id);
      }
    }
    const incomingIds = new Set(incoming.users.map(u => u && u.id).filter(Boolean));
    incoming.users = incoming.users.map(u => {
      if (!u || !u.id || (!fromAdmin && delUserSet.has(u.id))) return null;
      const prev = prevUsersMap.get(u.id);
      if (!prev) {
        if (!fromAdmin) return null;
        if (u.password && !u.passwordHash) u.passwordHash = hashPassword(u.password);
        return u;
      }
      const merged = {
        ...prev,
        ...u,
        email: (fromAdmin || (viewerId && u.id === viewerId)) ? (u.email || prev.email) : (prev.email || u.email),
        uid: prev.uid || u.uid,
        deviceId: prev.deviceId || u.deviceId,
        deviceHistory: Array.from(new Set([...(prev.deviceHistory || []), ...(u.deviceHistory || []), ...(u.deviceId ? [u.deviceId] : [])])),
        lastIp: prev.lastIp || u.lastIp || '',
        ipHistory: Array.from(new Set([...(prev.ipHistory || []), ...(u.ipHistory || [])])),
        passwordHash: prev.passwordHash || (u.password ? hashPassword(u.password) : undefined)
      };
      if (!fromAdmin) {
        // Normal kilab istemcisi admin tarafından verilen VIP/Coin/Yetki/Ban verilerini asla ezemez!
        merged.vipExpiresAt = prev.vipExpiresAt;
        merged.vipPlan = prev.vipPlan;
        merged.verified = prev.verified;
        merged.isOfficialAdminAccount = prev.isOfficialAdminAccount;
        merged.activeTitle = prev.activeTitle;
        merged.titleExpiresAt = prev.titleExpiresAt;
        merged.weeklyTitle = prev.weeklyTitle;
        merged.weeklyFrameExpiresAt = prev.weeklyFrameExpiresAt;
        merged.earnedFrames = prev.earnedFrames;
        merged.shinyName = prev.shinyName;
        merged.unlimitedArtistDuets = prev.unlimitedArtistDuets;
        merged.banned = prev.banned;
        merged.banExpiresAt = prev.banExpiresAt;
        merged.bannedUntil = prev.bannedUntil;
        merged.banReason = prev.banReason;
        if (u.id !== viewerId && typeof prev.coins === 'number') {
          merged.coins = prev.coins;
        }
      }
      if (viewerId && merged.id === viewerId && ip) {
        recordUserNetwork(merged, ip, u.deviceId);
      }
      return merged;
    }).filter(Boolean);
    incoming.deletedUserIds = Array.from(delUserSet).slice(-1000);
        // Preserve soft-deleted performances for Admin Panel view
        const prevDelPerfs = Array.isArray(sharedState.deletedPerformances) ? sharedState.deletedPerformances : [];
        const incDelPerfs = Array.isArray(incoming.deletedPerformances) ? incoming.deletedPerformances : [];
        const dpMap = new Map();
        [...prevDelPerfs, ...incDelPerfs].forEach(dp => { if (dp && dp.id) dpMap.set(dp.id, dp); });
        incoming.deletedPerformances = Array.from(dpMap.values()).slice(-500);
        // Preserve accepted message request state across clients
        const prevMsgStatus = new Map();
        (sharedState.messages || []).forEach(m => { if (m && m.id && m.requestStatus === 'accepted') prevMsgStatus.set(m.id, true); });
        if (Array.isArray(incoming.messages)) {
          incoming.messages.forEach(m => { if (m && m.id && prevMsgStatus.get(m.id)) m.requestStatus = 'accepted'; });
        }
    if (!fromAdmin) {
      for (const prevU of sharedState.users) {
        if (!incomingIds.has(prevU.id)) incoming.users.push(prevU);
      }
    }
  }

  // Kullanıcı bazlı sohbet silme zamanlarını (clearedThreadAt) en yüksek zaman damgasıyla koru
  if (sharedState && Array.isArray(sharedState.users) && Array.isArray(incoming.users)) {
    const prevClearMap = new Map();
    sharedState.users.forEach(u => {
      if (u && u.id && u.clearedThreadAt && typeof u.clearedThreadAt === 'object') {
        prevClearMap.set(u.id, u.clearedThreadAt);
      }
    });
    incoming.users.forEach(u => {
      if (!u || !u.id) return;
      const prevC = prevClearMap.get(u.id) || {};
      const incC = (u.clearedThreadAt && typeof u.clearedThreadAt === 'object') ? u.clearedThreadAt : {};
      const mergedC = { ...prevC };
      Object.keys(incC).forEach(k => {
        const val = Number(incC[k] || 0);
        if (val > Number(mergedC[k] || 0)) mergedC[k] = val;
      });
      if (Object.keys(mergedC).length) u.clearedThreadAt = mergedC;
    });
  }
  // Bakım modu: admin günceller, normal istemciler mevcut değeri asla ezmez
  if (sharedState && !fromAdmin) {
    if (sharedState.maintenanceMode) incoming.maintenanceMode = sharedState.maintenanceMode;
  } else if (incoming && !incoming.maintenanceMode && sharedState && sharedState.maintenanceMode) {
    incoming.maintenanceMode = sharedState.maintenanceMode;
  }

  // Mesajları, bildirimleri, profil ziyaretlerini ve şikayetleri asla diğer kullanıcıların verisini ezmeden birleştir
  if (sharedState && Array.isArray(sharedState.messages) && Array.isArray(incoming.messages)) {
    const incomingIds = new Set(incoming.messages.map(m => m.id));
    const preserved = sharedState.messages.filter(m => !incomingIds.has(m.id));
    if (preserved.length && (viewerId || incoming.messages.length === 0)) {
      incoming.messages = [...preserved, ...incoming.messages];
    }
  }
  if (sharedState && Array.isArray(sharedState.notifications) && Array.isArray(incoming.notifications)) {
    const notifMap = new Map();
    sharedState.notifications.forEach(n => { if (n && n.id) notifMap.set(n.id, n); });
    incoming.notifications.forEach(n => {
      if (!n || !n.id) return;
      const prev = notifMap.get(n.id);
      notifMap.set(n.id, prev ? { ...prev, ...n, read: !!(prev.read || n.read) } : n);
    });
    incoming.notifications = Array.from(notifMap.values())
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 600);
  }
  if (sharedState && Array.isArray(sharedState.profileViews)) {
    const incViews = Array.isArray(incoming.profileViews) ? incoming.profileViews : [];
    const incIds = new Set(incViews.map(v => v.id).filter(Boolean));
    const preservedViews = sharedState.profileViews.filter(v => !v.id || !incIds.has(v.id));
    const mergedViews = [...incViews, ...preservedViews];
    const seenKeys = new Set();
    incoming.profileViews = mergedViews.filter(v => {
      const k = v.id || `${v.targetId}_${v.viewerId}_${v.viewedAt}`;
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    }).slice(0, 5000);
  }
  if (sharedState && Array.isArray(sharedState.reports)) {
    const incReps = Array.isArray(incoming.reports) ? incoming.reports : [];
    if (!fromAdmin) {
      const existingIds = new Set(sharedState.reports.map(r => r.id));
      const brandNewReps = incReps.filter(r => r && r.id && !existingIds.has(r.id));
      incoming.reports = [...brandNewReps, ...sharedState.reports];
    } else {
      const incIds = new Set(incReps.map(r => r && r.id).filter(Boolean));
      const preservedReps = sharedState.reports.filter(r => r && r.id && !incIds.has(r.id));
      incoming.reports = [...incReps, ...preservedReps];
    }
  }
  if (sharedState && Array.isArray(sharedState.adminLogs) && !fromAdmin) {
    incoming.adminLogs = sharedState.adminLogs;
  }
  if (sharedState) {
    const prevTx = Array.isArray(sharedState.transactions) ? sharedState.transactions : [];
    const incTx = Array.isArray(incoming.transactions) ? incoming.transactions : [];
    const seenTx = new Set();
    incoming.transactions = [...incTx, ...prevTx].filter(tx => {
      if (!tx || !tx.id || seenTx.has(tx.id)) return false;
      seenTx.add(tx.id);
      return true;
    }).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 1000);
  }

  // Şarkıları, performansları (beğeni/yorum/vokal dahil), canlı yayınları ve sesli odaları koruyarak birleştir
  if (sharedState && !fromAdmin) {
    const delSongSet = new Set([
      ...(Array.isArray(sharedState.deletedSongIds) ? sharedState.deletedSongIds : []),
      ...(Array.isArray(incoming.deletedSongIds) ? incoming.deletedSongIds : [])
    ].filter(Boolean));
    if (Array.isArray(sharedState.songs)) {
      const incSongs = (Array.isArray(incoming.songs) ? incoming.songs : []).filter(s => s && s.id && !delSongSet.has(s.id));
      const incSongIds = new Set(incSongs.map(s => s.id));
      const preservedSongs = sharedState.songs.filter(s => s && s.id && !delSongSet.has(s.id) && !incSongIds.has(s.id));
      incoming.songs = [...incSongs, ...preservedSongs];
    }
    incoming.deletedSongIds = Array.from(delSongSet);
    const delPerfSet = new Set([
      ...(Array.isArray(sharedState.deletedPerfIds) ? sharedState.deletedPerfIds : []),
      ...(Array.isArray(incoming.deletedPerfIds) ? incoming.deletedPerfIds : []),
      ...(Array.isArray(incoming._deletedPerfIds) ? incoming._deletedPerfIds : [])
    ].filter(Boolean));
    incoming.deletedPerfIds = Array.from(delPerfSet).slice(-2000);
    if (Array.isArray(sharedState.performances)) {
      const incPerfs = (Array.isArray(incoming.performances) ? incoming.performances : []).filter(p => p && p.id && !delPerfSet.has(p.id));
      const prevPerfMap = new Map(sharedState.performances.map(p => [p.id, p]));
      const incPerfIds = new Set(incPerfs.map(p => p && p.id).filter(Boolean));
      incoming.performances = incPerfs.map(p => {
        const prev = prevPerfMap.get(p.id);
        if (!prev) return p;
        const mergedLikes = Array.from(new Set([...(prev.likes || []), ...(p.likes || [])]));
        const prevComments = Array.isArray(prev.comments) ? prev.comments : [];
        const incComments = Array.isArray(p.comments) ? p.comments : [];
        const seenCm = new Set();
        const mergedComments = [...prevComments, ...incComments].filter(c => {
          const k = c.id || `${c.userId}_${c.text}`;
          if (seenCm.has(k)) return false;
          seenCm.add(k);
          return true;
        });
        return {
          ...prev,
          ...p,
          likes: p._likesTouched ? (p.likes || []) : mergedLikes,
          comments: mergedComments,
          partners: Array.from(new Set([...(prev.partners || []), ...(p.partners || [])])),
          partnerVocals: (() => {
            const arr = [...(Array.isArray(prev.partnerVocals) ? prev.partnerVocals : []), ...(Array.isArray(p.partnerVocals) ? p.partnerVocals : [])];
            const seen = new Set();
            return arr.filter(x => { const k = (x && (x.userId + '_' + x.vocalUrl)) || ''; if (!k || seen.has(k)) return false; seen.add(k); return true; });
          })(),
          vocalUrl: p.vocalUrl || prev.vocalUrl,
          duration: p.duration || prev.duration
        };
      });
      for (const prevP of sharedState.performances) {
        if (prevP && prevP.id && !incPerfIds.has(prevP.id) && !delPerfSet.has(prevP.id)) {
          incoming.performances.push(prevP);
        }
      }
      delete incoming._deletedPerfIds;
    }
    if (Array.isArray(sharedState.liveRooms)) {
      const incLive = Array.isArray(incoming.liveRooms) ? incoming.liveRooms : [];
      const prevLiveMap = new Map(sharedState.liveRooms.map(r => [r.id, r]));
      const incLiveIds = new Set(incLive.map(r => r && r.id).filter(Boolean));
      incoming.liveRooms = incLive.map(r => {
        const prev = prevLiveMap.get(r.id);
        if (!prev) return r;
        const usePrev = (prev.updatedAt || 0) > (r.updatedAt || 0);
        const mergedParts = Array.from(new Set([...(prev.activeParticipants || []), ...(r.activeParticipants || [])]));
        const seenM = new Set();
        const mergedMsgs = [...(prev.messages || []), ...(r.messages || [])].filter(m => {
          const k = m.id || `${m.userId}_${m.text}_${m.createdAt||''}`;
          if (seenM.has(k)) return false;
          seenM.add(k);
          return true;
        }).slice(-150);
        if (usePrev) {
          return { ...r, ...prev, activeParticipants: mergedParts, messages: mergedMsgs };
        }
        return { ...prev, ...r, activeParticipants: r._partsUpdated ? (r.activeParticipants || []) : mergedParts, messages: mergedMsgs };
      });
      for (const prevR of sharedState.liveRooms) {
        if (prevR && prevR.id && !incLiveIds.has(prevR.id)) {
          incoming.liveRooms.push(prevR);
        }
      }
    }
    if (Array.isArray(sharedState.voiceRooms)) {
      const incVoice = Array.isArray(incoming.voiceRooms) ? incoming.voiceRooms : [];
      const prevVoiceMap = new Map(sharedState.voiceRooms.map(v => [v.id, v]));
      const incVoiceIds = new Set(incVoice.map(v => v && v.id).filter(Boolean));
      incoming.voiceRooms = incVoice.map(v => {
        const prev = prevVoiceMap.get(v.id);
        if (!prev) return v;
        if ((prev.updatedAt || 0) > (v.updatedAt || 0)) {
          return { ...v, seats: prev.seats, lockedSeats: prev.lockedSeats, selfMutedUsers: prev.selfMutedUsers, mutedUsers: prev.mutedUsers, updatedAt: prev.updatedAt };
        }
        return v;
      });
      for (const prevV of sharedState.voiceRooms) {
        if (prevV && prevV.id && !incVoiceIds.has(prevV.id) && !(incoming._deletedVoiceIds || []).includes(prevV.id)) {
          incoming.voiceRooms.push(prevV);
        }
      }
      delete incoming._deletedVoiceIds;
    }
  }

  if (sharedState && !fromAdmin) {
    if (sharedState.featuredMeta) incoming.featuredMeta = sharedState.featuredMeta;
    ['featuredStarIds', 'featuredTrendIds', 'featuredMonthlyIds', 'featuredTopLikedIds', 'featuredTopDuetsIds', 'featuredTopGroupsIds'].forEach(k => {
      if (Array.isArray(sharedState[k])) incoming[k] = sharedState[k];
    });
  }

  if (fromAdmin && sharedState && Array.isArray(sharedState.songs) && Array.isArray(incoming.songs)) {
    const incSet = new Set(incoming.songs.map(s => s && s.id).filter(Boolean));
    const newlyDeleted = sharedState.songs.filter(s => s && s.id && !incSet.has(s.id)).map(s => s.id);
    incoming.deletedSongIds = Array.from(new Set([...(sharedState.deletedSongIds || []), ...(incoming.deletedSongIds || []), ...newlyDeleted])).slice(-300);
  }
  if (sharedState && Array.isArray(sharedState.users) && sharedState.users.length > 1 && (!Array.isArray(incoming.users) || incoming.users.length <= 1) && !fromAdmin) {
    incoming.users = sharedState.users;
  }
  persistSharedState(incoming);
  await pushCloudNow().catch(() => {});
  broadcastState();
  res.json({ ok: true });
});

function broadcastEvent(obj) {
  const payload = JSON.stringify(obj);
  wss.clients.forEach((client) => {
    if (client.readyState === 1) client.send(payload);
  });
}

function broadcastState() {
  broadcastEvent({ type: 'state_updated', ts: Date.now() });
}

const rooms = new Map();

wss.on('connection', (ws) => {
  let currentRoom = null;
  let wsUserId = null;
  let peerId = 'peer_' + Math.random().toString(36).slice(2, 10);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === 'time-sync-req') {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'time-sync-res', clientTs: msg.clientTs, serverTime: Date.now() }));
        }
        return;
      }
      if (msg.type === 'join-room') {
        currentRoom = msg.roomId;
        if (msg.userId) wsUserId = String(msg.userId);
        if (!rooms.has(currentRoom)) rooms.set(currentRoom, new Map());
        rooms.get(currentRoom).set(peerId, ws);
        for (const [id, client] of rooms.get(currentRoom)) {
          if (id !== peerId && client.readyState === 1) {
            client.send(JSON.stringify({ type: 'peer-joined', peerId, roomId: currentRoom, userId: wsUserId }));
          }
        }
        return;
      }

      if (msg.type === 'mic2-state-updated' && msg.roomId && sharedState && Array.isArray(sharedState.liveRooms)) {
        const lr = sharedState.liveRooms.find(x => x.id === msg.roomId);
        if (lr) {
          if (msg.mic1UserId !== undefined) lr.mic1UserId = msg.mic1UserId;
          if (msg.mic2UserId !== undefined) lr.mic2UserId = msg.mic2UserId;
          if (Array.isArray(msg.mic2Invites)) lr.mic2Invites = msg.mic2Invites;
          if (Array.isArray(msg.mic2PendingRequests)) lr.mic2PendingRequests = msg.mic2PendingRequests;
          if (Array.isArray(msg.micQueue)) lr.micQueue = msg.micQueue;
          if (msg.sysMsg && msg.sysMsg.id) {
            lr.messages = lr.messages || [];
            if (!lr.messages.some(m => m && m.id === msg.sysMsg.id)) lr.messages.push(msg.sysMsg);
          }
          persistSharedState(sharedState);
        }
      }
      if (msg.type === 'sync-playback' && currentRoom && currentRoom.startsWith('live_') && sharedState && Array.isArray(sharedState.liveRooms)) {
        const lid = currentRoom.slice(5);
        const lr = sharedState.liveRooms.find(x => x.id === lid);
        if (lr) {
          const actorId = wsUserId || msg.musicHostId || null;
          const isAuthorizedOnStage = !actorId || lr.hostId === actorId || lr.mic1UserId === actorId || lr.mic2UserId === actorId;
          if (!isAuthorizedOnStage) return;
          if (msg.songId !== undefined) lr.songId = msg.songId;
          lr.isPlaying = !!msg.playing;
          lr.currentTime = Number(msg.currentTime || 0);
          lr.musicHostId = msg.musicHostId || null;
          lr.songStartedAt = msg.playing ? (Date.now() - lr.currentTime * 1000) : null;
        }
      }
      if (currentRoom && rooms.has(currentRoom)) {
        const roomPeers = rooms.get(currentRoom);
        if (msg.targetPeerId && roomPeers.has(msg.targetPeerId)) {
          const target = roomPeers.get(msg.targetPeerId);
          if (target.readyState === 1) {
            target.send(JSON.stringify({ ...msg, fromPeerId: peerId }));
          }
        } else {
          for (const [id, client] of roomPeers) {
            if (id !== peerId && client.readyState === 1) {
              client.send(JSON.stringify({ ...msg, fromPeerId: peerId }));
            }
          }
        }
      }
    } catch (e) {}
  });

  ws.on('close', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      const roomPeers = rooms.get(currentRoom);
      roomPeers.delete(peerId);
      for (const [, client] of roomPeers) {
        if (client.readyState === 1) {
          client.send(JSON.stringify({ type: 'peer-left', peerId }));
        }
      }
      if (roomPeers.size === 0) rooms.delete(currentRoom);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`KILAB Ana Site & Güvenli API + WebRTC Sunucusu yayında: http://localhost:${PORT}`);
});
