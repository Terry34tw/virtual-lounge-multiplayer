// 虛擬交誼廳多人伺服器：Node.js + ws，單一房間，無需建置步驟
// 啟動：PORT=3000 node server.js（或 npm start）
// 協定一律是 JSON：{ type, ... }，詳見 README.md
const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = Number(process.env.PORT || 3000);
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const DATA_FILE = path.join(__dirname, 'data.json');
const WORLD = { w: 800, h: 560 };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- 公布欄：伺服器記憶體 + data.json 持久化 ----------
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
    if (Array.isArray(saved) && saved.length) bulletin = saved;
  }
} catch (e) { console.error('讀取 data.json 失敗，使用預設公告：', e.message); }
function saveBulletin() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(bulletin, null, 2), 'utf8'); }
  catch (e) { console.error('寫入 data.json 失敗：', e.message); }
}

// ---------- 小遊戲狀態（伺服器為唯一真相） ----------
let ttt = { board: Array(9).fill(''), players: [], turn: 0, winner: null, over: false };
function tttPublic() { return { board: ttt.board, players: ttt.players, turn: ttt.turn, winner: ttt.winner, over: ttt.over }; }
function tttCheckWin(b) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,c,d] of lines) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
  return null;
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
function publicPlayer(p) {
  return { id: p.id, name: p.name, color: p.color, hair: p.hair, shirt: p.shirt, hat: p.hat, x: p.x, y: p.y, dir: p.dir, score: p.score };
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
          x: clamp(360 + Math.random() * 80, 40, WORLD.w - 40),
          y: clamp(260 + Math.random() * 60, 90, WORLD.h - 40),
          dir: 'down', score: 0, lastMegaphone: 0,
        };
        players.set(id, me);
        ws.send(JSON.stringify({ type: 'welcome', id, players: allPlayers(), bulletin, ttt: tttPublic(), quiz: quizPublic() }));
        broadcast({ type: 'player_joined', player: publicPlayer(me) }, id);
        console.log(`加入：${me.name} (${id})，目前 ${players.size} 人`);
        break;
      }
      case 'move': {
        me.x = clamp(Number(msg.x) || me.x, 24, WORLD.w - 24);
        me.y = clamp(Number(msg.y) || me.y, 76, WORLD.h - 24);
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
      case 'bulletin_post': {
        const title = String(msg.title || '').trim().slice(0, 40);
        const body = String(msg.body || '').trim().slice(0, 200);
        if (!title || !body) { ws.send(JSON.stringify({ type: 'error', message: '標題和內容都要填寫' })); return; }
        const item = { id: 'u' + Date.now(), title, body, author: me.name, time: new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) };
        bulletin.unshift(item);
        saveBulletin();
        broadcast({ type: 'bulletin_new', item });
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
    players.delete(me.id);
    // 若離開者正在下井字棋，清空棋局避免卡住
    if (ttt.players.includes(me.id)) ttt = { board: Array(9).fill(''), players: [], turn: 0, winner: null, over: false };
    broadcast({ type: 'player_left', id: me.id });
    broadcast({ type: 'ttt', state: tttPublic() });
    console.log(`離開：${me.name} (${me.id})，目前 ${players.size} 人`);
  });
  ws.on('error', () => {});
});

httpServer.listen(PORT, () => {
  console.log(`虛擬交誼廳伺服器已啟動：http://localhost:${PORT}`);
  console.log(`WebSocket：ws://localhost:${PORT}`);
});
