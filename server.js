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

function hashPassword(pw) {
  return crypto.createHash('sha256').update(String(pw || '')).digest('hex');
}

function migrateUsers(st) {
  if (!st || !Array.isArray(st.users)) return st;
  st.users = st.users.map(u => {
    const copy = { ...u };
    if (copy.password && !copy.passwordHash) {
      copy.passwordHash = hashPassword(copy.password);
    }
    delete copy.password;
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

function persistSharedState(nextState) {
  sharedState = migrateUsers(nextState);
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(sharedState), 'utf8');
  } catch (e) {}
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
  if (req.path.toLowerCase().includes('admin')) {
    return res.status(404).send('Sayfa bulunamadı');
  }
  next();
});

app.use(express.json({ limit: '15mb' }));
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

// Güvenli Kimlik Doğrulama (Şifreler asla tarayıcıya gönderilmez)
app.post('/api/auth/register', (req, res) => {
  const { email, password, displayName, username, deviceId } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');
  if (!cleanEmail || !cleanEmail.includes('@') || !cleanPass) {
    return res.status(400).json({ ok: false, error: 'Geçerli e-posta ve şifre zorunludur.' });
  }
  if (!sharedState) {
    sharedState = { users: [], songs: [], performances: [], liveRooms: [], voiceRooms: [], messages: [], notifications: [], reports: [], profileViews: [], activities: [] };
  }
  const users = sharedState.users || [];
  if (users.some(u => (u.email || '').toLowerCase() === cleanEmail)) {
    return res.status(409).json({ ok: false, error: 'Bu e-posta adresi zaten kayıtlı!' });
  }
  const cleanUsername = (String(username || cleanEmail.split('@')[0]).trim().toLowerCase().replace(/[^a-z0-9_]/g, '')) || ('user' + Date.now().toString().slice(-4));
  if (users.some(u => (u.username || '').toLowerCase() === cleanUsername)) {
    return res.status(409).json({ ok: false, error: 'Bu kullanıcı adı (@nick) zaten kullanılıyor!' });
  }
  const maxUid = users.reduce((mx, u) => Math.max(mx, Number(u.uid || 1000000000)), 1000000000);
  const newUser = {
    id: 'u' + Date.now(),
    uid: String(maxUid + 1),
    username: cleanUsername,
    displayName: String(displayName || cleanEmail.split('@')[0]).trim(),
    email: cleanEmail,
    passwordHash: hashPassword(cleanPass),
    bio: 'KILAB sahnesinde yeni ses',
    isOnline: true,
    lastActiveAt: Date.now(),
    verified: false,
    vipExpiresAt: Date.now() + 7 * 86400000,
    vipPlan: 'trial',
    coins: 0,
    dailyStarsUsed: 0,
    dailyStarsDate: new Date().toISOString().slice(0, 10),
    giftsReceived: 0,
    receivedGifts: {},
    giftInventory: {},
    earnedFrames: [],
    activeFrame: 'none',
    activeTitle: '',
    followers: [],
    following: [],
    blockedUsers: [],
    favPerformances: [],
    pinnedPerfId: null,
    deviceId: deviceId || ('DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase()),
    privacy: { showProfileViews: true, showOnlineStatus: true, readReceipts: true },
    frozenAt: null,
    freezeExpiresAt: null,
    bannedUntil: null
  };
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
  const { userId, displayName, username, bio, activeFrame, currentPassword, newPassword } = req.body || {};
  if (!sharedState || !Array.isArray(sharedState.users)) {
    return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });
  }
  const u = sharedState.users.find(x => x.id === userId);
  if (!u) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı.' });

  if (username) {
    const cleanUn = String(username).trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUn && sharedState.users.some(x => x.id !== u.id && (x.username || '').toLowerCase() === cleanUn)) {
      return res.status(409).json({ ok: false, error: 'Bu kullanıcı adı (@nick) zaten alınmış!' });
    }
    if (cleanUn) u.username = cleanUn;
  }
  if (displayName && String(displayName).trim()) u.displayName = String(displayName).trim();
  if (typeof bio === 'string') u.bio = bio.trim();
  if (activeFrame) u.activeFrame = activeFrame;

  if (newPassword && String(newPassword).trim()) {
    if (!currentPassword || u.passwordHash !== hashPassword(currentPassword)) {
      return res.status(403).json({ ok: false, error: 'Şifre değiştirmek için mevcut şifrenizi doğru girmelisiniz!' });
    }
    u.passwordHash = hashPassword(String(newPassword).trim());
  }
  persistSharedState(sharedState);
  broadcastState();
  res.json({ ok: true, user: sanitizeUserForPublic(u, u.id) });
});

// İstemci için filtrelenmiş güvenli API (Başkalarının e-postası, UID'si, şifresi ve DM'leri gönderilmez)
app.get('/api/public-state', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const viewerId = req.query.viewerId ? String(req.query.viewerId) : null;
  res.json({ ok: true, state: sanitizeStateForClient(sharedState, viewerId) });
});

// Admin Paneli (klbadmnwork) senkron API'si (Şifre hashleri ve özel DM metinleri yine de gizlenir)
app.get('/api/state', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, state: sanitizeStateForAdmin(sharedState) });
});

app.post('/api/state', (req, res) => {
  if (!req.body || !req.body.state) {
    return res.status(400).json({ ok: false, error: 'Geçersiz veri' });
  }
  const incoming = req.body.state;
  // Mevcut sunucu passwordHash, email, uid ve diğer kullanıcıların mesajlarını koru
  if (sharedState && Array.isArray(sharedState.users) && Array.isArray(incoming.users)) {
    const prevUsersMap = new Map(sharedState.users.map(u => [u.id, u]));
    incoming.users = incoming.users.map(u => {
      const prev = prevUsersMap.get(u.id);
      if (!prev) return u;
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
    if (preserved.length && req.body.viewerId) {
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

// WebRTC & Canlı Oda Sinyal + Senkronizasyon Sunucusu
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
