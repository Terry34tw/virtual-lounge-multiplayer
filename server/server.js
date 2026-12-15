// 虛擬交誼廳多人伺服器：Node.js + ws，單一房間，無需建置步驟
// 啟動：PORT=3000 node server.js（或 npm start）
// 協定一律是 JSON：{ type, ... }，詳見 README.md
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const WebSocket = require('ws');

const PORT = Number(process.env.PORT || 3000);
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const DATA_FILE = path.join(__dirname, 'data.json');
const WORLD = { w: 800, h: 560 };
// 立體背景的地板可走範圍，與前端 WALK 一致（避開後牆/櫃台）
const WALK = { minX: 70, maxX: 730, minY: 205, maxY: 515 };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- 公布欄：外部 Redis（Upstash REST）長期保存 + data.json 備份 ----------
// 設定 UPSTASH_REDIS_REST_URL 與 UPSTASH_REDIS_REST_TOKEN 兩個環境變數才啟用外部保存；
// 未設定時維持 data.json 行為（本機可用，Render 免費版重啟/重新部署會遺失）。
// token 只從環境變數讀取，絕不寫進程式或 log。
const UPSTASH_URL = String(process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const UPSTASH_TOKEN = String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const BULLETIN_EXTERNAL_ENABLED = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const BULLETIN_KEY = 'virtual-lounge:bulletin:v1';
const BULLETIN_MAX = 500;
const SEED_BULLETIN = [
  { id: 'seed-1', title: '歡迎來到虛擬交誼廳', body: '這裡是大家的休息空間，請互相尊重、保持友善。靠近其他玩家按 E 可以打招呼。', author: '管理員', time: '2026-12-11 09:00' },
  { id: 'seed-2', title: '每週五晚上 8 點：遊戲之夜', body: '遊戲區開放井字棋與知識問答，贏家可以獲得分數，歡迎大家一起來玩。', author: '管理員', time: '2026-12-11 09:00' },
  { id: 'seed-3', title: '公布欄使用方式', body: '靠近北邊牆上的公布欄按 E 可以查看公告，任何人都可以張貼新公告。', author: '管理員', time: '2026-12-11 09:00' },
  { id: 'seed-4', title: '求助方式', body: '需要幫忙時請按「求助」按鈕，會在你的位置升起信標，並通知離你最近的玩家。', author: '管理員', time: '2026-12-11 09:00' },
];
let bulletin = SEED_BULLETIN.slice();
try {
  if (fs.existsSync(DATA_FILE)) {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    // 空陣列是合法狀態（公告被管理者刪光），不可復活預設公告。
    if (Array.isArray(saved)) bulletin = saved.filter((it) => it && typeof it.title === 'string' && typeof it.body === 'string').slice(0, BULLETIN_MAX);
  }
} catch (e) { console.error('讀取 data.json 失敗，使用預設公告：', e.message); }

// ---------- 管理者（刪除公告）----------
// 密碼只從環境變數 ADMIN_PASSWORD 讀取，由站長自己在 Render Environment 設定；
// 未設定時管理者登入停用，沒有任何預設密碼或後門。密碼不回傳前端、不寫 log。
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_MAX_FAILS = 5;
function adminPasswordMatches(input) {
  // 先雜湊成固定長度再用 timingSafeEqual，長度不同也安全、不洩漏長度。
  const a = crypto.createHash('sha256').update(String(input)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function saveBulletinLocal() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(bulletin, null, 2), 'utf8'); }
  catch (e) { console.error('寫入 data.json 失敗：', e.message); }
}
// 外部寫入排隊依序執行，避免連續張貼時較舊的快照晚到、蓋掉較新的公告。
let bulletinSaveChain = Promise.resolve();
function saveBulletin() {
  saveBulletinLocal();
  if (!BULLETIN_EXTERNAL_ENABLED) return bulletinSaveChain;
  const snapshot = JSON.stringify(bulletin.slice(0, BULLETIN_MAX));
  bulletinSaveChain = bulletinSaveChain.then(async () => {
    try {
      const res = await fetch(UPSTASH_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['SET', BULLETIN_KEY, snapshot]),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.text().catch(() => '');
    } catch (e) {
      // 外部保存失敗只記錄，不中斷張貼玩家的連線；本機 data.json 已先備份。
      console.error('公布欄寫入外部資料庫失敗（已保留本機備份）：', e.message);
    }
  });
  return bulletinSaveChain;
}
async function initBulletin() {
  if (!BULLETIN_EXTERNAL_ENABLED) {
    console.log('公布欄：未設定外部資料庫，使用本機 data.json 保存');
    return;
  }
  try {
    const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(BULLETIN_KEY)}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data && typeof data.result === 'string' && data.result) {
      const saved = JSON.parse(data.result);
      if (Array.isArray(saved)) {
        // 空陣列 [] 是合法狀態（公告被刪光），以空公布欄啟動，不復活預設公告；
        // 只有外部尚無資料（result null）才走下方初始化。
        bulletin = saved.filter((it) => it && typeof it.title === 'string' && typeof it.body === 'string').slice(0, BULLETIN_MAX);
        saveBulletinLocal();
        console.log(`公布欄：已從外部資料庫載入 ${bulletin.length} 則公告`);
        return;
      }
    }
    // 外部尚無資料：用現有 data.json/預設公告初始化並寫回外部一次。
    console.log('公布欄：外部資料庫尚無公告，以目前公告初始化');
    await saveBulletin();
  } catch (e) {
    console.error('公布欄讀取外部資料庫失敗，改用本機 data.json/預設公告：', e.message);
  }
}

// ---------- 小遊戲狀態（伺服器為唯一真相） ----------
let ttt = { board: Array(9).fill(''), players: [], turn: 0, winner: null, over: false };
function tttPublic() { return { board: ttt.board, players: ttt.players, turn: ttt.turn, winner: ttt.winner, over: ttt.over }; }
function tttCheckWin(b) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,c,d] of lines) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
  return null;
}

// ---------- 私人聊天室（最多 4 人） ----------
const rooms = new Map(); // id -> {id, name, creatorId, members:Set}
let nextRoomId = 1;
function roomPublic(r) { return { id: r.id, name: r.name, creatorId: r.creatorId, members: [...r.members] }; }
function sendTo(p, msg) { if (p && p.ws.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify(msg)); }
function broadcastRoom(r, msg, except) {
  for (const id of r.members) { if (except && id === except) continue; sendTo(players.get(id), msg); }
}
function leaveAllRooms(p, notify = true) {
  for (const r of [...rooms.values()]) {
    if (!r.members.has(p.id)) continue;
    r.members.delete(p.id);
    if (notify) broadcastRoom(r, { type: 'room_left', roomId: r.id, id: p.id, name: p.name, members: [...r.members] });
    if (r.members.size === 0) rooms.delete(r.id);
  }
}

const QUIZ_QUESTIONS = [
  { q: '台灣的首都是哪裡？', options: ['台北', '台中', '高雄', '台南'], answer: 0 },
  { q: '一年有幾個月？', options: ['10', '11', '12', '13'], answer: 2 },
  { q: '彩虹通常有幾種主要顏色？', options: ['5', '6', '7', '8'], answer: 2 },
  { q: '水的化學式是什麼？', options: ['CO2', 'H2O', 'O2', 'NaCl'], answer: 1 },
  { q: '一週有幾天？', options: ['5', '6', '7', '8'], answer: 2 },
  { q: '100 除以 4 等於多少？', options: ['20', '25', '30', '40'], answer: 1 },
];
let quiz = { active: false, index: -1, question: null, options: [], answered: {} };
function quizPublic() {
  return quiz.active ? { active: true, question: quiz.question, options: quiz.options } : { active: false, question: null, options: [] };
}

// ---------- 玩家 ----------
const players = new Map(); // id -> player
let nextId = 1;
const ALLOWED = {
  hairStyle: ['short', 'bob', 'long', 'bun', 'ponytail', 'curly'],
  shirtStyle: ['tee', 'polo', 'hoodie'],
  accessory: ['none', 'glasses', 'earrings', 'cap', 'beanie', 'headband'],
  pants: ['#2c3e50', '#5d6d7e', '#7a4a21', '#8e44ad', '#c0392b', '#27ae60'],
  avatarType: ['human', 'beagle', 'bird', 'yellowBoy', 'blueGirl', 'stripedBoy', 'blanketBoy', 'orangeCat', 'whiteDog', 'blueMan', 'pinkWoman', 'greyKitten', 'pinkCat'],
};
const pickAllowed = (v, list, fallback) => (typeof v === 'string' && list.includes(v) ? v : fallback);
function publicPlayer(p) {
  return { id: p.id, name: p.name, color: p.color, hair: p.hair, shirt: p.shirt, hat: p.hat,
    hairStyle: p.hairStyle, shirtStyle: p.shirtStyle, accessory: p.accessory, pants: p.pants, avatarType: p.avatarType,
    x: p.x, y: p.y, dir: p.dir, score: p.score };
}
function allPlayers() { return [...players.values()].map(publicPlayer); }
function broadcast(msg, except) {
  const data = JSON.stringify(msg);
  for (const p of players.values()) {
    if (except && p.id === except) continue;
    if (p.ws.readyState === WebSocket.OPEN) p.ws.send(data);
  }
}
function nearestOther(me) {
  let best = null, bestD = Infinity;
  for (const p of players.values()) {
    if (p.id === me.id) continue;
    const d = Math.hypot(p.x - me.x, p.y - me.y);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

// ---------- HTTP：只負責提供前端靜態檔案 ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const httpServer = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';
  const file = path.normalize(path.join(CLIENT_DIR, urlPath));
  if (!file.startsWith(CLIENT_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('找不到檔案'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server: httpServer });
wss.on('connection', (ws) => {
  let me = null;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // 尚未加入前，只接受 join
    if (!me && msg.type !== 'join') return;

    switch (msg.type) {
      case 'join': {
        if (me) return;
        const id = 'p' + (nextId++);
        me = {
          id, ws,
          name: String(msg.name || '訪客').slice(0, 12) || '訪客',
          color: String(msg.color || '#f2c89b'),
          hair: String(msg.hair || '#3b2f2f'),
          shirt: String(msg.shirt || '#4a90d9'),
          hat: String(msg.hat || 'none'),
          // 新版選角欄位（舊客戶端沒有這些欄位時用預設值，舊客戶端收到新欄位會直接忽略）
          hairStyle: pickAllowed(msg.hairStyle, ALLOWED.hairStyle, 'short'),
          shirtStyle: pickAllowed(msg.shirtStyle, ALLOWED.shirtStyle, 'tee'),
          accessory: pickAllowed(msg.accessory, ALLOWED.accessory, 'none'),
          pants: pickAllowed(msg.pants, ALLOWED.pants, '#2c3e50'),
          // 漫畫造型（舊客戶端沒送時預設一般人物；不合法值一律 human）
          avatarType: pickAllowed(msg.avatarType, ALLOWED.avatarType, 'human'),
          x: clamp(360 + Math.random() * 80, WALK.minX, WALK.maxX),
          y: clamp(330 + Math.random() * 60, WALK.minY, WALK.maxY),
          dir: 'down', score: 0, lastMegaphone: 0,
          // 管理者登入狀態只存在這條連線，斷線即失效。
          isAdmin: false, adminFails: 0,
        };
        players.set(id, me);
        ws.send(JSON.stringify({ type: 'welcome', id, players: allPlayers(), bulletin, ttt: tttPublic(), quiz: quizPublic() }));
        broadcast({ type: 'player_joined', player: publicPlayer(me) }, id);
        console.log(`加入：${me.name} (${id})，目前 ${players.size} 人`);
        break;
      }
      case 'move': {
        me.x = clamp(Number(msg.x) || me.x, WALK.minX, WALK.maxX);
        me.y = clamp(Number(msg.y) || me.y, WALK.minY, WALK.maxY);
        if (['up','down','left','right'].includes(msg.dir)) me.dir = msg.dir;
        broadcast({ type: 'player_moved', id: me.id, x: me.x, y: me.y, dir: me.dir }, me.id);
        break;
      }
      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 100);
        if (!text) return;
        // 全場聊天紀錄給所有人；對話泡泡只給 220px 內的玩家（由前端依距離顯示）
        broadcast({ type: 'chat', id: me.id, name: me.name, text, x: me.x, y: me.y });
        break;
      }
      case 'megaphone': {
        const now = Date.now();
        if (now - me.lastMegaphone < 20000) {
          ws.send(JSON.stringify({ type: 'error', message: `大聲公冷卻中，請再等 ${Math.ceil((20000 - (now - me.lastMegaphone)) / 1000)} 秒` }));
          return;
        }
        const text = String(msg.text || '').trim().slice(0, 100);
        if (!text) return;
        me.lastMegaphone = now;
        broadcast({ type: 'megaphone', name: me.name, text });
        break;
      }
      case 'help': {
        const near = nearestOther(me);
        broadcast({ type: 'help', fromId: me.id, fromName: me.name, x: me.x, y: me.y, nearestId: near ? near.id : null, nearestName: near ? near.name : null });
        break;
      }
      case 'emote': {
        const EMOTES = { wave: '👋', dance: '💃', heart: '❤️', laugh: '😂', clap: '👏' };
        if (!EMOTES[msg.emote]) return;
        broadcast({ type: 'emote', id: me.id, name: me.name, emote: msg.emote, icon: EMOTES[msg.emote], x: me.x, y: me.y });
        break;
      }
      case 'social': {
        const ACTIONS = { greet: '👋 打招呼', heart: '❤️ 送愛心', gift: '🎁 送禮物', dance: '💃 邀請跳舞' };
        if (!ACTIONS[msg.action]) return;
        const target = players.get(String(msg.targetId || ''));
        broadcast({ type: 'social', fromId: me.id, fromName: me.name, targetId: target ? target.id : null, targetName: target ? target.name : null, action: msg.action, label: ACTIONS[msg.action] });
        break;
      }
      case 'snack': {
        const SNACKS = { cookie: '🍪 餅乾', drink: '🥤 飲料', popcorn: '🍿 爆米花' };
        if (!SNACKS[msg.snack]) return;
        broadcast({ type: 'snack', id: me.id, name: me.name, snack: msg.snack, label: SNACKS[msg.snack], share: !!msg.share, x: me.x, y: me.y });
        break;
      }
      case 'photo': {
        broadcast({ type: 'photo', id: me.id, name: me.name, x: me.x, y: me.y });
        break;
      }
      case 'room_create': {
        const name = String(msg.name || '').trim().slice(0, 20) || `${me.name} 的聊天室`;
        const id = 'r' + (nextRoomId++);
        const room = { id, name, creatorId: me.id, members: new Set([me.id]) };
        rooms.set(id, room);
        sendTo(me, { type: 'room_created', room: roomPublic(room) });
        break;
      }
      case 'room_invite': {
        const room = rooms.get(String(msg.roomId || ''));
        if (!room) { sendTo(me, { type: 'error', message: '找不到這個聊天室' }); return; }
        if (!room.members.has(me.id)) { sendTo(me, { type: 'error', message: '你不是這個聊天室的成員' }); return; }
        if (room.members.size >= 4) { sendTo(me, { type: 'error', message: '聊天室已滿，最多 4 人' }); return; }
        const target = players.get(String(msg.targetId || ''));
        if (!target) { sendTo(me, { type: 'error', message: '找不到要邀請的玩家' }); return; }
        if (room.members.has(target.id)) { sendTo(me, { type: 'error', message: target.name + ' 已經在聊天室裡了' }); return; }
        sendTo(target, { type: 'room_invite', roomId: room.id, roomName: room.name, fromId: me.id, fromName: me.name });
        break;
      }
      case 'room_join': {
        const room = rooms.get(String(msg.roomId || ''));
        if (!room) { sendTo(me, { type: 'error', message: '找不到這個聊天室，聊天室可能已關閉' }); return; }
        if (room.members.has(me.id)) { sendTo(me, { type: 'room_created', room: roomPublic(room) }); return; }
        if (room.members.size >= 4) { sendTo(me, { type: 'error', message: '聊天室已滿，最多 4 人' }); return; }
        room.members.add(me.id);
        sendTo(me, { type: 'room_created', room: roomPublic(room) });
        broadcastRoom(room, { type: 'room_joined', roomId: room.id, id: me.id, name: me.name, members: [...room.members] }, me.id);
        break;
      }
      case 'room_decline': {
        const room = rooms.get(String(msg.roomId || ''));
        if (room) sendTo(players.get(room.creatorId), { type: 'room_declined', roomId: room.id, roomName: room.name, id: me.id, name: me.name });
        break;
      }
      case 'room_leave': {
        const room = rooms.get(String(msg.roomId || ''));
        if (!room || !room.members.has(me.id)) return;
        room.members.delete(me.id);
        sendTo(me, { type: 'room_left', roomId: room.id, id: me.id, name: me.name, members: [...room.members] });
        broadcastRoom(room, { type: 'room_left', roomId: room.id, id: me.id, name: me.name, members: [...room.members] });
        if (room.members.size === 0) { rooms.delete(room.id); }
        break;
      }
      case 'room_chat': {
        const room = rooms.get(String(msg.roomId || ''));
        if (!room || !room.members.has(me.id)) { sendTo(me, { type: 'error', message: '你不在這個聊天室裡' }); return; }
        const text = String(msg.text || '').trim().slice(0, 100);
        if (!text) return;
        broadcastRoom(room, { type: 'room_chat', roomId: room.id, id: me.id, name: me.name, text });
        break;
      }
      case 'bulletin_post': {
        const title = String(msg.title || '').trim().slice(0, 40);
        const body = String(msg.body || '').trim().slice(0, 200);
        if (!title || !body) { ws.send(JSON.stringify({ type: 'error', message: '標題和內容都要填寫' })); return; }
        const item = { id: 'u' + Date.now(), title, body, author: me.name, time: new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) };
        bulletin.unshift(item);
        bulletin = bulletin.slice(0, BULLETIN_MAX);
        saveBulletin();
        broadcast({ type: 'bulletin_new', item });
        break;
      }
      case 'admin_login': {
        if (me.isAdmin) { ws.send(JSON.stringify({ type: 'admin_ok' })); break; }
        if (!ADMIN_PASSWORD) {
          ws.send(JSON.stringify({ type: 'admin_fail', message: '管理者登入尚未啟用：伺服器未設定 ADMIN_PASSWORD，請站長先在 Render Environment 設定後重新部署' }));
          break;
        }
        if (me.adminFails >= ADMIN_MAX_FAILS) {
          ws.send(JSON.stringify({ type: 'admin_fail', message: '登入失敗次數過多，請重新整理頁面後再試' }));
          break;
        }
        if (adminPasswordMatches(String(msg.password ?? '').slice(0, 512))) {
          me.isAdmin = true;
          me.adminFails = 0;
          ws.send(JSON.stringify({ type: 'admin_ok' }));
        } else {
          me.adminFails += 1;
          const locked = me.adminFails >= ADMIN_MAX_FAILS;
          const message = locked
            ? '密碼錯誤，登入失敗次數過多，請重新整理頁面後再試'
            : `密碼錯誤（還可再試 ${ADMIN_MAX_FAILS - me.adminFails} 次）`;
          // 失敗加小延遲，減慢猜密碼速度；不記錄輸入內容。
          setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'admin_fail', message })); }, 500);
        }
        break;
      }
      case 'admin_logout': {
        me.isAdmin = false;
        ws.send(JSON.stringify({ type: 'admin_logged_out' }));
        break;
      }
      case 'bulletin_delete': {
        // 伺服器端檢查管理者身分，不可只靠前端隱藏按鈕。
        if (!me.isAdmin) { ws.send(JSON.stringify({ type: 'error', message: '只有管理者可以刪除公告，請先登入管理者' })); break; }
        const id = String(msg.id || '');
        const idx = bulletin.findIndex((it) => it.id === id);
        if (idx === -1) { ws.send(JSON.stringify({ type: 'error', message: '找不到這則公告，可能已被刪除' })); break; }
        bulletin.splice(idx, 1);
        saveBulletin();
        broadcast({ type: 'bulletin_deleted', id });
        break;
      }
      case 'ttt_join': {
        if (ttt.players.includes(me.id)) return;
        if (ttt.players.length >= 2) { ws.send(JSON.stringify({ type: 'error', message: '井字棋已經有兩位玩家了，請稍後再加入' })); return; }
        ttt.players.push(me.id);
        if (ttt.players.length === 2) { ttt.board = Array(9).fill(''); ttt.turn = 0; ttt.winner = null; ttt.over = false; }
        broadcast({ type: 'ttt', state: tttPublic() });
        break;
      }
      case 'ttt_move': {
        const idx = Number(msg.index);
        if (ttt.over || ttt.players.length < 2) return;
        if (ttt.players[ttt.turn] !== me.id) { ws.send(JSON.stringify({ type: 'error', message: '還沒輪到你' })); return; }
        if (!Number.isInteger(idx) || idx < 0 || idx > 8 || ttt.board[idx]) return;
        ttt.board[idx] = ttt.turn === 0 ? 'O' : 'X';
        const win = tttCheckWin(ttt.board);
        if (win) { ttt.winner = ttt.players[win === 'O' ? 0 : 1]; ttt.over = true; const w = players.get(ttt.winner); if (w) w.score += 10; }
        else if (ttt.board.every(Boolean)) { ttt.over = true; }
        else ttt.turn = 1 - ttt.turn;
        broadcast({ type: 'ttt', state: tttPublic() });
        broadcast({ type: 'scores', players: allPlayers() });
        break;
      }
      case 'ttt_reset': {
        ttt = { board: Array(9).fill(''), players: [], turn: 0, winner: null, over: false };
        broadcast({ type: 'ttt', state: tttPublic() });
        break;
      }
      case 'quiz_start': {
        if (quiz.active) return;
        const qi = Math.floor(Math.random() * QUIZ_QUESTIONS.length);
        const q = QUIZ_QUESTIONS[qi];
        quiz = { active: true, index: qi, question: q.q, options: q.options, answer: q.answer, answered: {} };
        broadcast({ type: 'quiz', state: quizPublic() });
        break;
      }
      case 'quiz_answer': {
        if (!quiz.active) return;
        if (quiz.answered[me.id] !== undefined) return;
        const choice = Number(msg.choice);
        quiz.answered[me.id] = choice;
        const correct = choice === quiz.answer;
        if (correct) me.score += 10;
        ws.send(JSON.stringify({ type: 'quiz_result', correct, score: me.score, answer: quiz.options[quiz.answer] }));
        broadcast({ type: 'scores', players: allPlayers() });
        // 全部在線玩家都答完就結束本題
        if (Object.keys(quiz.answered).length >= players.size) {
          quiz.active = false;
          broadcast({ type: 'quiz', state: quizPublic() });
          broadcast({ type: 'chat', id: 'system', name: '系統', text: '本題結束，答案是：' + quiz.options[quiz.answer], x: 0, y: 0 });
        }
        break;
      }
      default: break;
    }
  });

  ws.on('close', () => {
    if (!me) return;
    leaveAllRooms(me);
    players.delete(me.id);
    // 若離開者正在下井字棋，清空棋局避免卡住
    if (ttt.players.includes(me.id)) ttt = { board: Array(9).fill(''), players: [], turn: 0, winner: null, over: false };
    broadcast({ type: 'player_left', id: me.id });
    broadcast({ type: 'ttt', state: tttPublic() });
    console.log(`離開：${me.name} (${me.id})，目前 ${players.size} 人`);
  });
  ws.on('error', () => {});
});

// 先載入外部公布欄再開始接受連線，確保第一位玩家 welcome 拿到長期保存的公告；
// 外部讀取失敗時 initBulletin 會 fallback，不會阻止伺服器啟動。
initBulletin().catch((e) => console.error('公布欄初始化失敗，使用本機公告：', e.message)).finally(() => {
  httpServer.listen(PORT, () => {
    console.log(`虛擬交誼廳伺服器已啟動：http://localhost:${PORT}`);
    console.log(`WebSocket：ws://localhost:${PORT}`);
  });
});
