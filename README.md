# 虛擬交誼廳 — 真多人 2D 版

一個可以真正多人同時在同一個房間裡的 2D 虛擬交誼廳原型。
前端是單一 HTML 頁面（不用建置步驟），後端是 Node.js + `ws` WebSocket 伺服器（只有一個依賴）。

## 畫面風格：精緻像素風

以暖木棕、奶油、鼠尾草綠與陶土橘為主色（參考 `style-previews/` 的像素風示意圖，但大廳已收斂為單一克制配色，見下）。大廳與角色先畫在 400×280 的低解析度離屏畫布上，再以 `image-rendering: pixelated`、關閉平滑的方式放大，呈現清晰的像素顆粒；中文名字、對話泡泡與區域標籤則在全解析度覆蓋層繪製，保證可讀。角色是像素精靈：深色描邊、髮絲亮面、服裝細節（領子／口袋／帽子）、鞋子與像素陰影，6 種髮型與 6 種配件在像素形式下都可辨認；走路有兩幀擺動、站著有輕微呼吸起伏。UI 面板與按鈕是像素風：深棕粗邊框、階梯式陰影、暖色面板，手機按鈕仍維持至少 44px。登入捲動修正保留（`#login` 的 `min-height: 0` 與底部固定的進入按鈕列）。

### 配色（大廳環境，2026-12-11 收斂版）

大廳環境只用一組克制配色，區域靠家具與布局區分，不靠鮮豔色塊：暖木棕 `#8a5a2b` 系（地板、牆面、家具）、奶油 `#f7ead0` / `#fff8ee`（牆面、面板、文字背景）、鼠尾草綠 `#7a9a7a`（唯一輔色：地毯、沙發、植物、遊戲機細節、舞池格子）、陶土橘 `#c47a4a`（唯一強調色：主要按鈕、公告釘、舞池音符），深棕 `#3a2a1a` 只作描邊與文字；大聲公／求助沿用暗紅 `#b3402e`（語義需要）。角色衣著顏色在選角器裡仍可自由選，不受此限。

## 功能

- **登入選角**：輸入名字，選 6 種膚色、8 種髮色、6 種髮型（短髮／鮑伯／長髮／丸子頭／馬尾／捲髮）、8 種上衣顏色、3 種上衣款式（T恤／POLO衫／連帽衫）、6 種褲色、6 種配件（眼鏡／耳環／鴨舌帽／毛帽／髮帶），即時預覽角色；另有 6 個命名快速造型與 🎲 隨機造型。
- **手機優先**：畫布填滿手機螢幕（直式也適用）、頂部按鈕改為大圖示、聊天可收合為底部面板、所有按鈕至少 44px、支援安全區、不會左右捲動；電腦版照常可用。
- **即時移動**：WASD／方向鍵、點地面移動、手機虛擬搖桿（已平滑化）；本機預測＋遠端玩家插值平滑移動，移動中每 30ms 同步、方向改變立刻同步，速度略提升至 210。
- **互動不用 E**：靠近區域或玩家時，右下角出現大橘色「互動」按鈕；點一下其他玩家可開啟互動選單（打招呼／送愛心／送禮物／邀請跳舞）。電腦仍可按 E。
- **表情與新區域**：底部表情列 👋揮手 💃跳舞 ❤️愛心 😂大笑 👏拍手，表情會顯示在頭上 3 秒並寫入聊天；舞池（跳舞＋音符粒子）、點心吧（拿餅乾／飲料／爆米花、可分享）、拍照點（附近玩家一起擺姿勢 📸）。
- **私人聊天室（最多 4 人）**：靠近或點一下其他玩家，選「🔒 開聊天室 / 邀請聊天」即可開房並邀請對方；被邀請的人會看到接受／婉拒提示。聊天室是獨立視窗（頂部 🔒 私聊室按鈕可開啟），有成員列表、只給成員看的訊息、離開按鈕；人數上限 4 人（開房者＋3 人），滿了會顯示「聊天室已滿，最多 4 人」；沒人時聊天室自動關閉。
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
| `join` | `{ name, color, hair, shirt, hat, hairStyle, shirtStyle, accessory, pants }`（新欄位有預設值，舊客戶端可省略） |
| `move` | `{ x, y, dir }`，移動中約 30ms 送一次，方向改變立刻送 |
| `emote` | `{ emote: wave/dance/heart/laugh/clap }` |
| `social` | `{ action: greet/heart/gift/dance, targetId }` |
| `snack` | `{ snack: cookie/drink/popcorn, share: true/false }` |
| `photo` | 無其他欄位 |
| `room_create` | `{ name }`，開房者自動成為成員 |
| `room_invite` | `{ roomId, targetId }`，被邀請者收到 `room_invite` |
| `room_join` / `room_decline` | 接受／婉拒邀請；滿 4 人時加入會被拒絕 |
| `room_chat` | `{ roomId, text }`，只廣播給該房成員 |
| `room_leave` | `{ roomId }`，房間沒人時自動關閉 |
| `chat` | `{ text }` |
| `megaphone` | `{ text }`，20 秒冷卻 |
| `help` | 無其他欄位 |
| `bulletin_post` | `{ title, body }` |
| `ttt_join` / `ttt_move` / `ttt_reset` | 井字棋，`ttt_move` 帶 `{ index }` |
| `quiz_start` / `quiz_answer` | 問答，`quiz_answer` 帶 `{ choice }` |

伺服器 → 客戶端：`welcome`、`player_joined`、`player_left`、`player_moved`、`chat`、`megaphone`、`help`、`bulletin_new`、`ttt`、`quiz`、`quiz_result`、`scores`、`emote`、`social`、`snack`、`photo`、`room_created`、`room_invite`、`room_joined`、`room_left`、`room_chat`、`room_declined`、`error`。

## 常見問題

- **打開是空白或連不上**：先確認伺服器有啟動、網址沒有打錯；Render 免費版剛喚醒時請等 30–60 秒再重新整理。
- **看不到其他人**：確認大家用的是同一個網址；本機測試時，兩個視窗都要連到同一個 `localhost:3000`。
- **大聲公說冷卻中**：每人 20 秒只能廣播一次，等冷卻結束再試。
- **公告不見了**：公告存在 `server/data.json`；若部署平台每次部署都重建檔案系統（例如 Render 免費版），重部署後公告可能回到預設 4 則，正式使用時建議改接資料庫。
