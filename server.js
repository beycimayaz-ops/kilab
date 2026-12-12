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

function migrateUsers(st) {
  if (!st) return st;
  st = ensureOfficialKilabAccount(st);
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

async function loadFromCloudIfConfigured() {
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
  if (Buffer.byteLength(raw, 'utf8') <= 90000) return raw;
  // JSONBin 100KB limitini aşmamak için ağır medya dataURL'lerini küçült/çıkar ama hesap, şifre, e-posta, profileViews, reports verilerini %100 koru
  const slim = {
    ...st,
    liveRooms: [],
    performances: (st.performances || []).slice(0, 40).map(p => ({ ...p, audioDataUrl: undefined })),
    songs: (st.songs || []).slice(0, 80).map(s => ({ ...s, audioDataUrl: undefined })),
    messages: (st.messages || []).slice(-120),
    notifications: (st.notifications || []).slice(0, 100),
    profileViews: (st.profileViews || []).slice(0, 400),
    users: (st.users || []).map(u => ({
      ...u,
      avatarDataUrl: (u.avatarDataUrl && u.avatarDataUrl.length > 4000) ? '' : u.avatarDataUrl,
      coverDataUrl: (u.coverDataUrl && u.coverDataUrl.length > 4000) ? '' : u.coverDataUrl
    }))
  };
  return JSON.stringify(slim);
}

let cloudSaveTimer = null;
async function pushCloudNow() {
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
  if (!CLOUD_DB_URL || !sharedState) return;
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
  return {
    ...st,
    users: (st.users || []).map(u => sanitizeUserForPublic(u, viewerId)),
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

app.use(express.json({ limit: '25mb' }));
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

app.post('/api/auth/register', async (req, res) => {
  await cloudLoadPromise;
  const ip = getClientIp(req);
  if (sharedState && Array.isArray(sharedState.bannedIPs) && ip && sharedState.bannedIPs.includes(ip)) {
    return res.status(403).json({ ok: false, error: 'Bu IP adresi platformdan engellenmiştir.' });
  }
  const { email, password, displayName, username, deviceId } = req.body || {};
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
  res.json({ ok: true, user: sanitizeUserForPublic(newUser, newUser.id) });
});

app.post('/api/auth/login', async (req, res) => {
  await cloudLoadPromise;
  const ip = getClientIp(req);
  if (sharedState && Array.isArray(sharedState.bannedIPs) && ip && sharedState.bannedIPs.includes(ip)) {
    return res.status(403).json({ ok: false, error: 'Bu IP adresi platformdan engellenmiştir.' });
  }
  const { email, password, deviceId } = req.body || {};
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
  broadcastState();
  res.json({ ok: true, user: sanitizeUserForPublic(u, u.id) });
});

// Admin Panel: kullanıcıya şifre & e-posta atama + resmi @kilab mesajı gönderme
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

app.post('/api/admin/send-official-message', async (req, res) => {
  await cloudLoadPromise;
  const { toUserId, text } = req.body || {};
  if (!sharedState || !text || !toUserId) {
    return res.status(400).json({ ok: false, error: 'Hedef kullanıcı ve mesaj metni gerekli.' });
  }
  sharedState = ensureOfficialKilabAccount(sharedState);
  const official = sharedState.users.find(u => (u.username || '').toLowerCase() === 'kilab');
  if (!official) return res.status(404).json({ ok: false, error: 'Resmi @kilab hesabı bulunamadı.' });
  sharedState.messages = sharedState.messages || [];
  const msgObj = {
    id: 'm_adm_' + Date.now(),
    from: official.id,
    to: toUserId,
    text: String(text).trim(),
    time: 'Şimdi',
    createdAt: Date.now(),
    read: false,
    status: 'delivered',
    requestStatus: 'accepted',
    isAutoWelcome: false,
    invitePerfId: null
  };
  sharedState.messages.push(msgObj);
  persistSharedState(sharedState);
  broadcastEvent({ type: 'dm_received', message: msgObj });
  res.json({ ok: true });
});

// Anlık Mesaj & Sohbet (kayıp/gecikme olmadan atomik + WebSocket yayını)
app.post('/api/chat/live', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, text } = req.body || {};
  if (!sharedState || !roomId || !userId || !text) return res.status(400).json({ ok: false });
  const r = (sharedState.liveRooms || []).find(x => x.id === roomId);
  if (!r) return res.status(404).json({ ok: false, error: 'Yayın sona erdi.' });
  if ((r.mutedUsers || []).includes(userId)) return res.status(403).json({ ok: false, error: 'Susturuldun!' });
  r.messages = r.messages || [];
  const msgObj = { id: 'lc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), userId, text: String(text), time: 'Şimdi', createdAt: Date.now() };
  r.messages.push(msgObj);
  if (r.messages.length > 150) r.messages = r.messages.slice(-150);
  persistSharedState(sharedState);
  broadcastEvent({ type: 'live_chat', roomId, message: msgObj });
  res.json({ ok: true, message: msgObj });
});

app.post('/api/chat/voice', async (req, res) => {
  await cloudLoadPromise;
  const { roomId, userId, text } = req.body || {};
  if (!sharedState || !roomId || !userId || !text) return res.status(400).json({ ok: false });
  const v = (sharedState.voiceRooms || []).find(x => x.id === roomId);
  if (!v) return res.status(404).json({ ok: false, error: 'Oda bulunamadı.' });
  if ((v.mutedUsers || []).includes(userId)) return res.status(403).json({ ok: false, error: 'Susturuldun!' });
  v.messages = v.messages || [];
  const msgObj = { id: 'vc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), userId, text: String(text), time: 'Şimdi', createdAt: Date.now() };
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
  sharedState.profileViews = sharedState.profileViews || [];
  const nowMs = Date.now();
  const viewObj = {
    id: 'pv_' + nowMs + '_' + Math.random().toString(36).slice(2, 6),
    targetId,
    viewerId,
    viewedAt: nowMs,
    dateTimeStr: new Date(nowMs).toLocaleString('tr-TR')
  };
  sharedState.profileViews.unshift(viewObj);
  if (sharedState.profileViews.length > 5000) sharedState.profileViews = sharedState.profileViews.slice(0, 5000);
  persistSharedState(sharedState);
  res.json({ ok: true, view: viewObj });
});

app.post('/api/support/guest', async (req, res) => {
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
  const nowStr = new Date().toLocaleString('tr-TR');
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

app.post('/api/room/kick', async (req, res) => {
  await cloudLoadPromise;
  const { kind, roomId, targetUserId } = req.body || {};
  if (!sharedState || !roomId || !targetUserId) return res.status(400).json({ ok: false });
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

app.get('/api/public-state', async (req, res) => {
  await cloudLoadPromise;
  res.setHeader('Cache-Control', 'no-store');
  const viewerId = req.query.viewerId ? String(req.query.viewerId) : null;
  const deviceId = req.query.deviceId ? String(req.query.deviceId) : null;
  const ip = getClientIp(req);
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

  if (sharedState && Array.isArray(sharedState.users) && Array.isArray(incoming.users)) {
    const prevUsersMap = new Map(sharedState.users.map(u => [u.id, u]));
    incoming.users = incoming.users.map(u => {
      const prev = prevUsersMap.get(u.id);
      if (!prev) {
        if (u.password && !u.passwordHash) u.passwordHash = hashPassword(u.password);
        return u;
      }
      const merged = {
        ...prev,
        ...u,
        email: u.email || prev.email,
        uid: prev.uid || u.uid,
        deviceId: u.deviceId || prev.deviceId,
        deviceHistory: Array.from(new Set([...(prev.deviceHistory || []), ...(u.deviceHistory || []), ...(u.deviceId ? [u.deviceId] : [])])),
        lastIp: prev.lastIp || u.lastIp || '',
        ipHistory: Array.from(new Set([...(prev.ipHistory || []), ...(u.ipHistory || [])])),
        passwordHash: prev.passwordHash || (u.password ? hashPassword(u.password) : undefined)
      };
      if (viewerId && merged.id === viewerId && ip) {
        recordUserNetwork(merged, ip, u.deviceId);
      }
      return merged;
    });
  }

  // Mesajları, bildirimleri, profil ziyaretlerini ve şikayetleri asla diğer kullanıcıların verisini ezmeden birleştir
  if (sharedState && Array.isArray(sharedState.messages) && Array.isArray(incoming.messages)) {
    const incomingIds = new Set(incoming.messages.map(m => m.id));
    const preserved = sharedState.messages.filter(m => !incomingIds.has(m.id));
    if (preserved.length && (viewerId || incoming.messages.length === 0)) {
      incoming.messages = [...preserved, ...incoming.messages];
    }
  }
  if (sharedState && Array.isArray(sharedState.notifications) && Array.isArray(incoming.notifications) && viewerId) {
    const incomingNotifIds = new Set(incoming.notifications.map(n => n.id));
    const preservedNotifs = sharedState.notifications.filter(n => !incomingNotifIds.has(n.id) && n.toUserId !== viewerId);
    incoming.notifications = [...preservedNotifs, ...incoming.notifications];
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
  if (sharedState && Array.isArray(sharedState.reports) && viewerId) {
    const incReps = Array.isArray(incoming.reports) ? incoming.reports : [];
    const incRepIds = new Set(incReps.map(r => r.id));
    const preservedReps = sharedState.reports.filter(r => !incRepIds.has(r.id) && r.reporterId !== viewerId);
    incoming.reports = [...incReps, ...preservedReps];
  }

  persistSharedState(incoming);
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
  let peerId = 'peer_' + Math.random().toString(36).slice(2, 10);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === 'join-room') {
        currentRoom = msg.roomId;
        if (!rooms.has(currentRoom)) rooms.set(currentRoom, new Map());
        rooms.get(currentRoom).set(peerId, ws);
        for (const [id, client] of rooms.get(currentRoom)) {
          if (id !== peerId && client.readyState === 1) {
            client.send(JSON.stringify({ type: 'peer-joined', peerId, roomId: currentRoom }));
          }
        }
        return;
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
