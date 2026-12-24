<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="ro-mark-white.svg">
    <img src="ro-mark.svg" width="140" alt="Ro">
  </picture>
</p>

# 北美知識大亨 | North America Knowledge Tycoon

以美國、加拿大、格陵蘭為主題的閱讀問答遊戲原始碼。包含下課快閃、分組課堂、學生介面、教師後台、分級題庫，以及 D1 資料表遷移。版本：`0.15.6`（上課版畫面與榮譽榜修訂，Google 教師登入相容性修正）。

> **這是公開的程式碼發布版，並非完整媒體與可直接部署的正式站複本。** 角色圖、載具、地景、配音與音效依專案擁有者確認納入；題圖照片及電影畫面因來源標記與確認內容不一致，暫不附上。缺少的題圖請自行替換為有再散布權利的檔案。Pages 已提供後端 Google Identity Services 教師認證；不可讓瀏覽器自行宣告教師身分。


> **2026-12-25 已部署 v0.15.6**　[學生遊戲](https://north-america-knowledge-tycoon.pages.dev/game/) · [教師控制室](https://north-america-knowledge-tycoon.pages.dev/teacher/)。已完成 Google 教師登入、舊場次與下課紀錄讀取驗證。兩組報到、擲骰、作答、結算及頒獎輪播在獨立預覽環境驗證。詳見 [PAGES_DEPLOY.md](PAGES_DEPLOY.md)。

## v0.15.6 修正

- 改善 Cloudflare Workers 讀取 Google 驗證公鑰的相容性，並分別提示登入逾時與 Google 公鑰服務錯誤。
- 上課版 16:9 橫式畫面與棋盤內直接點擊擲骰。
- 學生結束時顯示小組個人財產排行。
- 教師端依序播送各組冠軍，最後顯示全班財產冠、亞軍，支援暫停、前後切換與重播。
- 復原 Google 教師登入、經後端驗證的教師白名單及原站共用教師房間權限。
- 沿用原遊戲資產、同步 API、資料表及 D1 既有遊戲金鑰；相容仍有效的舊版教師 Cookie。

## 目錄

| 路徑 | 用途 |
| --- | --- |
| `public/game/` | 學生遊戲、題庫、原創角色與音效；題圖照片需另備 |
| `public/teacher/` | 教師介面；需要已驗證的後端教師身分 |
| `server/`、`app/`、`worker/` | API、頁面與 Worker 入口 |
| `drizzle/` | D1 資料表遷移，依序執行 `0000` 至 `0003` |
| `tests/` | 邏輯及 API 測試；錄音測試與其他程式測試可直接執行 |
| `.env.example` | 本機設定名稱範例，不含真正金鑰 |
| `ro-mark.svg`、`ro-mark-white.svg` | 原作者簽名；不是學校官方標誌 |

## 本機查看與測試

1. 使用 Node.js 22.13 或更新版本；執行 `npm ci`。
2. 本機測試依 `scripts/` 和 `vite.config.ts` 的 Cloudflare/Vinext 設定。執行 `node --test tests/*.test.cjs tests/*.test.mjs` 檢查程式邏輯；媒體測試須另備素材。
3. Pages 版在未追蹤的 .dev.vars 設定 Google Client ID 與教師白名單。詳細設定請見 [PAGES_DEPLOY.md](PAGES_DEPLOY.md)。
4. Pages 版請綁定獨立測試 D1。全新空庫可暫時設定 `ALLOW_EMPTY_DB_INIT=true`，首次 API 請求會依 `server/schema.json` 建表及產生測試金鑰。初始化後請關閉此設定。勿在既有資料庫執行。
5. 補齊有再散布權利的題圖後再檢查 `/game/` 與 `/teacher/`。原始碼中的素材路徑是參考位置，不表示這份倉庫已提供素材。

## 部署到外部網站

本專案的 API 使用 Cloudflare Pages Worker 與 D1。請設定 OAuth 來源、教師白名單和 DB 綁定。執行 `npm run pages:build` 後，將 `dist-pages/` 內容部署到獨立預覽環境測試。正式站沿用原 D1 設定。GitHub Pages 靜態網站無法提供此 API。

## 【布建時看這裡】單位設定

本版仍沿用達觀國中小的班級與座號規則：一年級至六年級每級三班；七年級至九年級每級十班；六年級座號上限 33。其他學校要修改時，請一起核對 `server/classroom-service.mjs`、`public/teacher/teacher.js`、`public/teacher/recess.js`、`public/game/recess-sync.js`、`public/game/classroom-engine.js` 的班級與座號條件。確認所有前後端限制一致，並重新執行測試。正式部署前也應逐題審查題庫是否適用。

## 安全與素材

- GitHub 只存程式與範例設定。請勿提交 `.env`、`.dev.vars`、金鑰、真實學生或教師紀錄。
- 電影畫面與題圖照片未納入此發布版。MIT 適用此倉庫內由專案擁有者提供並確認可分享的原始碼與原創媒體；第三方內容仍依各自授權。掌聲音效來源標記為 Wikimedia Commons CC0，見 `CREDITS.md`。
- 此公開倉庫的歷史從清理後版本開始；不要把原 Sites Git 歷史直接推到公開倉庫。

## 授權與版本

程式碼以 [MIT License](LICENSE) 發布。功能以原專案 v0.15.2 為整理基準；題圖照片未移植，Google 教師登入已重新實作。原正式站的資料、網址與設定不隨此原始碼複製。
