# 虛擬交誼廳 — 真多人 2D 版

一個可以真正多人同時在同一個房間裡的 2D 虛擬交誼廳原型。
前端是單一 HTML 頁面（不用建置步驟），後端是 Node.js + `ws` WebSocket 伺服器（只有一個依賴）。

## 功能

- **登入選角**：輸入名字，選膚色、髮色、上衣、帽子／髮型，即時預覽角色。
- **2D 交誼廳**：俯視木地板，含休息區、中央廣場、遊戲區、服務台、北牆公布欄。
- **即時移動**：WASD／方向鍵、點地面移動、手機虛擬搖桿；所有真人玩家的位置會即時同步，頭上有名字和分數。
- **聊天**：下方聊天列是全場聊天；220px 內的玩家會在頭上看到對話泡泡。
- **公布欄**：靠近北牆公布欄按 E 開啟，可看 4 則預設公告，任何人都能張貼新公告，公告存在伺服器 `server/data.json`，重開伺服器也不會消失。
- **大聲公**：上方「📣 大聲公」按鈕或靠近服務台按 E，全場顯示紅色橫幅，冷卻 20 秒（伺服器強制執行）。
- **求助**：上方「🆘 求助」按鈕，在你的位置升起紅色信標 10 秒，並通知離你最近的玩家。
- **小遊戲（共用狀態在伺服器）**：
  - 井字棋：遊戲區按 E 開啟，兩人輪流下棋，勝者加 10 分，可重置。
  - 知識問答：遊戲區按 E 開啟，伺服器隨機出題，答對加 10 分，全員答完自動結束本題。

## 檔案結構

```text
virtual-lounge-multiplayer/
├── client/index.html      # 前端單頁（伺服器會提供這個檔案）
├── server/
│   ├── server.js          # HTTP + WebSocket 伺服器
│   ├── package.json       # 只有 ws 一個依賴
│   └── data.json          # 公布欄持久化（第一次張貼公告後自動產生）
├── render.yaml            # Render 一鍵部署設定
├── Dockerfile             # Docker / Fly.io 部署用
└── README.md              # 本檔案
```

## 1）本機執行

需求：Node.js 18 以上。

```bash
cd server
npm install
npm start
```

然後用瀏覽器打開：

```text
http://localhost:3000
```

**兩人測試**：開兩個瀏覽器視窗（或一個正常視窗＋一個無痕視窗），
分別輸入不同名字進入同一個房間，移動其中一個人，另一個視窗應該立刻看到他移動；
在其中一個視窗聊天、廣播或求助，另一個視窗也會收到。

> 注意：同一個瀏覽器的兩個分頁也可以測試，但建議用無痕視窗，避免共用狀態造成混淆。

## 2）部署到 Render（免費方案）

1. 把這個資料夾推到 GitHub（公開或私人倉庫都可以）。
2. 到 [Render Dashboard](https://dashboard.render.com/) → **New +** → **Web Service**，選你的倉庫。
3. Render 會自動讀取根目錄的 `render.yaml`，使用 Node 免費方案。
   若是手動建立，請填：
   - Build Command：`npm install --prefix server`
   - Start Command：`npm start --prefix server`
4. 等部署完成，Render 會給你一個網址，例如 `https://virtual-lounge.onrender.com`。

**免費方案提醒**：免費版閒置約 15 分鐘後會休眠，第一次有人打開可能要等 30–60 秒才喚醒，這是正常的。

## 3）部署到 Fly.io

需求：先安裝 [flyctl](https://fly.io/docs/flyctl/install/) 並登入（`fly auth login`）。

```bash
# 在專案根目錄執行（已有 Dockerfile，不需要另外寫設定）
fly launch --no-deploy
# fly launch 會問你 App 名稱和區域，選一個沒人用過的名稱，例如 virtual-lounge-xxx
# 它可能產生 fly.toml，請確認裡面的 internal_port 是 3000

fly deploy
fly open
```

部署完成後，`fly open` 會打開你的公開網址，例如 `https://virtual-lounge-xxx.fly.dev`。

> Fly.io 免費額度會變動，請以 Fly.io 官方免費方案頁面為準；若額度用完，服務可能會停用或收費。

## 4）朋友怎麼加入

1. 把部署好的公開網址（Render 或 Fly.io 的網址）傳給朋友。
2. 朋友用手機或電腦瀏覽器打開網址，輸入名字、選好角色，按「進入交誼廳」。
3. 所有人都在同一個房間（本專案是單一房間，沒有分房），彼此看得到、聊得到天。
4. 若朋友說畫面沒人，請確認大家打開的是同一個網址，且沒有打錯字。

## WebSocket 協定（給想擴充的人）

伺服器同時提供 HTTP（前端）和 WebSocket（同一埠），訊息一律是 JSON。

客戶端 → 伺服器：

| type | 說明 |
| --- | --- |
| `join` | `{ name, color, hair, shirt, hat }` |
| `move` | `{ x, y, dir }`，客戶端節流約 50ms |
| `chat` | `{ text }` |
| `megaphone` | `{ text }`，20 秒冷卻 |
| `help` | 無其他欄位 |
| `bulletin_post` | `{ title, body }` |
| `ttt_join` / `ttt_move` / `ttt_reset` | 井字棋，`ttt_move` 帶 `{ index }` |
| `quiz_start` / `quiz_answer` | 問答，`quiz_answer` 帶 `{ choice }` |

伺服器 → 客戶端：`welcome`、`player_joined`、`player_left`、`player_moved`、`chat`、`megaphone`、`help`、`bulletin_new`、`ttt`、`quiz`、`quiz_result`、`scores`、`error`。

## 常見問題

- **打開是空白或連不上**：先確認伺服器有啟動、網址沒有打錯；Render 免費版剛喚醒時請等 30–60 秒再重新整理。
- **看不到其他人**：確認大家用的是同一個網址；本機測試時，兩個視窗都要連到同一個 `localhost:3000`。
- **大聲公說冷卻中**：每人 20 秒只能廣播一次，等冷卻結束再試。
- **公告不見了**：公告存在 `server/data.json`；若部署平台每次部署都重建檔案系統（例如 Render 免費版），重部署後公告可能回到預設 4 則，正式使用時建議改接資料庫。
