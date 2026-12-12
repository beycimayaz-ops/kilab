const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const DB_FILE = path.join(__dirname, 'kilab-db.json');

function loadSharedState() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      if (raw) return JSON.parse(raw);
    }
  } catch (e) {}
  return null;
}

let sharedState = loadSharedState();

function persistSharedState(nextState) {
  sharedState = nextState;
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(sharedState), 'utf8');
  } catch (e) {}
}

// CORS: Ayrı adresteki klbadmnwork admin panelinin bu API'ye bağlanabilmesi için
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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

app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Ortak Platform Verisi API (Tüm telefon/PC kullanıcıları ve klbadmnwork ile anlık senkron)
app.get('/api/state', (req, res) => {
  res.json({ ok: true, state: sharedState });
});

app.post('/api/state', (req, res) => {
  if (!req.body || !req.body.state) {
    return res.status(400).json({ ok: false, error: 'Geçersiz veri' });
  }
  persistSharedState(req.body.state);
  const payload = JSON.stringify({ type: 'state_updated', state: sharedState });
  wss.clients.forEach((client) => {
    if (client.readyState === 1) client.send(payload);
  });
  res.json({ ok: true });
});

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
  console.log(`KILAB Ana Site & Ortak API + WebRTC Sunucusu yayında: http://localhost:${PORT}`);
});
