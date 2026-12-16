/*
 * 미션 마피아 게임 서버 (1~2단계 프로토타입)
 * - 방 만들기 / 방 코드로 입장 / 재접속
 * - 캐릭터 이미지 전달
 * - 위치 동기화 (초당 15번)
 * - 테스트용 봇
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const GameMap = require('./public/shared/map.js');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 30;          // 한 방 최대 인원
const MAX_IMAGE_CHARS = 200000;  // 캐릭터 이미지 최대 크기 (약 150KB)
const TICK_MS = 1000 / 15;       // 위치를 보내는 간격
const REJOIN_GRACE_MS = 90000;   // 폰 화면이 꺼져도 90초 안에 돌아오면 자리 유지
const COLORS = ['#e5484d', '#3e63dd', '#30a46c', '#f76b15', '#8e4ec6', '#12a594',
  '#d6409f', '#ffc53d', '#0090ff', '#86a3b8', '#a18072', '#46a758'];

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

/** rooms: code -> room */
const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 헷갈리는 I, O 제외
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  const s = String(name || '').replace(/[<>]/g, '').trim().slice(0, 10);
  return s || '이름없음';
}

function cleanImage(img) {
  if (typeof img !== 'string') return null;
  if (!img.startsWith('data:image/')) return null;
  if (img.length > MAX_IMAGE_CHARS) return null;
  return img;
}

function pickColor(room) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}

function cleanLook(look) {
  return look === 'sticker' ? 'sticker' : 'badge';
}

function publicPlayer(p) {
  return { id: p.id, name: p.name, img: p.img, look: p.look, color: p.color, bot: !!p.bot, online: p.online };
}

function lobbyInfo(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    state: room.state,
    players: [...room.players.values()].map(publicPlayer),
  };
}

function broadcastLobby(room) {
  io.to(room.code).emit('room', lobbyInfo(room));
}

function placeAtSpawn(room) {
  const pts = GameMap.spawnPoints(room.players.size);
  [...room.players.values()].forEach((p, i) => {
    p.x = pts[i].x; p.y = pts[i].y; p.dir = 1; p.moving = false;
  });
}

function chooseNewHost(room) {
  const next = [...room.players.values()].find((p) => p.online && !p.bot);
  room.hostId = next ? next.id : null;
}

function removePlayer(room, id) {
  room.players.delete(id);
  if (room.hostId === id) chooseNewHost(room);
  const humans = [...room.players.values()].filter((p) => !p.bot);
  if (humans.length === 0) {
    rooms.delete(room.code);
    return;
  }
  broadcastLobby(room);
}

function addPlayer(room, socket, { clientId, name, img, look, bot }) {
  const p = {
    id: clientId,
    socketId: socket ? socket.id : null,
    name: cleanName(name),
    img: cleanImage(img),
    look: cleanLook(look),
    color: pickColor(room),
    bot: !!bot,
    online: true,
    x: 0, y: 0, dir: 1, moving: false,
    lastMove: 0,
  };
  room.players.set(p.id, p);
  if (room.state === 'playing') {
    const sp = GameMap.spawnPoints(1)[0];
    p.x = sp.x; p.y = sp.y;
  }
  return p;
}

function attach(socket, room, player) {
  socket.data.code = room.code;
  socket.data.playerId = player.id;
  socket.join(room.code);
  socket.emit('joined', { you: player.id, room: lobbyInfo(room), map: 'school' });
  if (room.state === 'playing') socket.emit('started', snapshot(room, true));
  broadcastLobby(room);
}

function snapshot(room, full) {
  const list = [];
  for (const p of room.players.values()) {
    list.push(full
      ? { id: p.id, x: Math.round(p.x), y: Math.round(p.y), d: p.dir, m: p.moving ? 1 : 0 }
      : [p.id, Math.round(p.x), Math.round(p.y), p.dir, p.moving ? 1 : 0]);
  }
  return full ? { t: Date.now(), players: list } : { t: Date.now(), p: list };
}

io.on('connection', (socket) => {
  socket.on('createRoom', (data, ack) => {
    if (typeof ack !== 'function') return;
    const clientId = String((data && data.clientId) || socket.id).slice(0, 40);
    const code = makeCode();
    const room = { code, hostId: clientId, state: 'lobby', players: new Map(), botCount: 0 };
    rooms.set(code, room);
    const p = addPlayer(room, socket, { clientId, name: data && data.name, img: data && data.img, look: data && data.look });
    ack({ ok: true });
    attach(socket, room, p);
  });

  socket.on('joinRoom', (data, ack) => {
    if (typeof ack !== 'function') return;
    const code = String((data && data.code) || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: '그런 방 코드가 없어요. 다시 확인해 주세요.' });
    const clientId = String((data && data.clientId) || socket.id).slice(0, 40);

    // 재접속: 같은 기기(clientId)가 다시 들어오면 자리 그대로
    const existing = room.players.get(clientId);
    if (existing && !existing.bot) {
      existing.socketId = socket.id;
      existing.online = true;
      if (existing.leaveTimer) { clearTimeout(existing.leaveTimer); existing.leaveTimer = null; }
      if (data.name) existing.name = cleanName(data.name);
      const img = cleanImage(data.img);
      if (img) { existing.img = img; existing.look = cleanLook(data.look); }
      if (!room.hostId) room.hostId = existing.id;
      ack({ ok: true, rejoined: true });
      return attach(socket, room, existing);
    }

    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: `방이 꽉 찼어요 (최대 ${MAX_PLAYERS}명).` });
    const p = addPlayer(room, socket, { clientId, name: data.name, img: data.img, look: data.look });
    ack({ ok: true });
    attach(socket, room, p);
  });

  socket.on('startGame', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    room.state = 'playing';
    placeAtSpawn(room);
    broadcastLobby(room);
    io.to(room.code).emit('started', snapshot(room, true));
  });

  socket.on('backToLobby', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    room.state = 'lobby';
    broadcastLobby(room);
    io.to(room.code).emit('lobby');
  });

  socket.on('addBot', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    if (room.players.size >= MAX_PLAYERS) return;
    room.botCount += 1;
    const p = addPlayer(room, null, { clientId: `bot-${room.botCount}-${Date.now()}`, name: `봇${room.botCount}`, bot: true });
    if (room.state === 'lobby') { p.x = 0; p.y = 0; }
    broadcastLobby(room);
  });

  socket.on('removeBots', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    for (const p of [...room.players.values()]) if (p.bot) room.players.delete(p.id);
    broadcastLobby(room);
  });

  socket.on('move', (m) => {
    const room = rooms.get(socket.data.code);
    if (!room || room.state !== 'playing' || !m) return;
    const p = room.players.get(socket.data.playerId);
    if (!p) return;
    const x = Number(m.x), y = Number(m.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // 너무 멀리 순간이동하는 값은 무시 (간단한 치팅 방지)
    const now = Date.now();
    const dt = Math.min(1, (now - (p.lastMove || now - 100)) / 1000) + 0.15;
    const maxStep = GameMap.PLAYER_SPEED * dt * 1.5;
    if (Math.hypot(x - p.x, y - p.y) > maxStep || GameMap.circleHitsWall(x, y, GameMap.PLAYER_RADIUS - 2)) {
      socket.emit('correct', { x: Math.round(p.x), y: Math.round(p.y) }); // 서버 위치로 되돌림
      p.lastMove = now;
      return;
    }
    p.x = x; p.y = y; p.dir = m.d === -1 ? -1 : 1; p.moving = !!m.m; p.lastMove = now;
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.code);
    if (!room) return;
    const p = room.players.get(socket.data.playerId);
    if (!p || p.socketId !== socket.id) return;
    p.online = false;
    p.moving = false;
    if (room.hostId === p.id) chooseNewHost(room);
    broadcastLobby(room);
    p.leaveTimer = setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && r.players.get(p.id) === p && !p.online) removePlayer(r, p.id);
    }, REJOIN_GRACE_MS);
  });
});

// 봇: 맵 위 아무 곳이나 골라 걸어감
function updateBots(room, dt) {
  for (const p of room.players.values()) {
    if (!p.bot) continue;
    if (!p.target || Math.random() < 0.002) p.target = GameMap.randomFloorPoint();
    const dx = p.target.x - p.x, dy = p.target.y - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 8) { p.target = null; p.moving = false; continue; }
    const step = GameMap.PLAYER_SPEED * 0.8 * dt;
    const next = GameMap.moveWithCollision(p.x, p.y, (dx / dist) * step, (dy / dist) * step, GameMap.PLAYER_RADIUS);
    if (Math.abs(next.x - p.x) + Math.abs(next.y - p.y) < step * 0.2) {
      p.stuck = (p.stuck || 0) + 1;
      if (p.stuck > 20) { p.target = null; p.stuck = 0; }
    } else p.stuck = 0;
    if (Math.abs(dx) > 1) p.dir = dx < 0 ? -1 : 1;
    p.x = next.x; p.y = next.y; p.moving = true;
  }
}

let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = (now - last) / 1000;
  last = now;
  for (const room of rooms.values()) {
    if (room.state !== 'playing') continue;
    updateBots(room, dt);
    io.to(room.code).volatile.emit('s', snapshot(room, false));
  }
}, TICK_MS);

server.listen(PORT, () => {
  console.log(`미션 마피아 서버 실행 중: http://localhost:${PORT}`);
});
