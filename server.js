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
      sharedState = migrateUsers(record);
      try { fs.writeFileSync(DB_FILE, JSON.stringify(sharedState), 'utf8'); } catch (e) {}
      console.log('Bulut veritabanından veriler yüklendi:', sharedState.users.length, 'kullanıcı');
    }
  } catch (e) {
    console.warn('Bulut veritabanı yükleme hatası:', e.message);
  }
}
loadFromCloudIfConfigured();

let cloudSaveTimer = null;
function syncToCloudDebounced() {
  if (!CLOUD_DB_URL || !sharedState) return;
  if (cloudSaveTimer) clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(async () => {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (CLOUD_DB_KEY) {
        headers['X-Master-Key'] = CLOUD_DB_KEY;
        headers['Authorization'] = 'Bearer ' + CLOUD_DB_KEY;
      }
      await fetch(CLOUD_DB_URL, {
        method: 'PUT',
        headers,
        body: JSON.stringify(sharedState)
      });
    } catch (e) {}
  }, 800);
}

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
    // KVKK: Admin paneline özel DM mesaj içerikleri gönderilmez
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

// Ana siteden admin dosyasına erişimi tamamen engelle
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

app.post('/api/auth/register', (req, res) => {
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
    deviceId: deviceId || ('DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase()),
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

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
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
  if (user.bannedUntil && user.bannedUntil > Date.now()) {
    return res.status(403).json({ ok: false, error: 'Hesabınız yönetici tarafından engellenmiş.' });
  }
  if (user.frozenAt) {
    user.frozenAt = null;
    user.freezeExpiresAt = null;
  }
  user.isOnline = true;
  user.lastActiveAt = Date.now();
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, user: sanitizeUserForPublic(user, user.id) });
});

app.post('/api/auth/update-profile', (req, res) => {
  const { userId, displayName, username, bio, activeFrame, avatarDataUrl, coverDataUrl, currentPassword, newPassword } = req.body || {};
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
app.post('/api/admin/set-user-auth', (req, res) => {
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

app.post('/api/admin/send-official-message', (req, res) => {
  const { toUserId, text } = req.body || {};
  if (!sharedState || !text || !toUserId) {
    return res.status(400).json({ ok: false, error: 'Hedef kullanıcı ve mesaj metni gerekli.' });
  }
  sharedState = ensureOfficialKilabAccount(sharedState);
  const official = sharedState.users.find(u => (u.username || '').toLowerCase() === 'kilab');
  if (!official) return res.status(404).json({ ok: false, error: 'Resmi @kilab hesabı bulunamadı.' });
  sharedState.messages = sharedState.messages || [];
  sharedState.messages.push({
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
  });
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true });
});

app.get('/api/public-state', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const viewerId = req.query.viewerId ? String(req.query.viewerId) : null;
  res.json({ ok: true, state: sanitizeStateForClient(sharedState, viewerId) });
});

app.get('/api/state', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, state: sanitizeStateForAdmin(sharedState) });
});

app.post('/api/state', (req, res) => {
  if (!req.body || !req.body.state) {
    return res.status(400).json({ ok: false, error: 'Geçersiz veri' });
  }
  const incoming = req.body.state;
  if (sharedState && Array.isArray(sharedState.users) && Array.isArray(incoming.users)) {
    const prevUsersMap = new Map(sharedState.users.map(u => [u.id, u]));
    incoming.users = incoming.users.map(u => {
      const prev = prevUsersMap.get(u.id);
      if (!prev) {
        if (u.password && !u.passwordHash) {
          u.passwordHash = hashPassword(u.password);
        }
        return u;
      }
      return {
        ...prev,
        ...u,
        email: u.email || prev.email,
        uid: u.uid || prev.uid,
        deviceId: u.deviceId || prev.deviceId,
        passwordHash: prev.passwordHash || (u.password ? hashPassword(u.password) : undefined)
      };
    });
  }
  if (sharedState && Array.isArray(sharedState.messages) && Array.isArray(incoming.messages)) {
    const incomingIds = new Set(incoming.messages.map(m => m.id));
    const preserved = sharedState.messages.filter(m => !incomingIds.has(m.id));
    if (preserved.length && (req.body.viewerId || incoming.messages.length === 0)) {
      incoming.messages = [...preserved, ...incoming.messages];
    }
  }
  if (sharedState && Array.isArray(sharedState.notifications) && Array.isArray(incoming.notifications) && req.body.viewerId) {
    const incomingNotifIds = new Set(incoming.notifications.map(n => n.id));
    const preservedNotifs = sharedState.notifications.filter(n => !incomingNotifIds.has(n.id) && n.toUserId !== req.body.viewerId);
    incoming.notifications = [...preservedNotifs, ...incoming.notifications];
  }
  persistSharedState(incoming);
  broadcastState();
  res.json({ ok: true });
});

function broadcastState() {
  const payload = JSON.stringify({ type: 'state_updated', ts: Date.now() });
  wss.clients.forEach((client) => {
    if (client.readyState === 1) client.send(payload);
  });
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
