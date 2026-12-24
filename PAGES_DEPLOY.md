# Cloudflare Pages 獨立網站準備紀錄

這是外部部署準備稿，**v0.15.3 尚未正式部署**。正式 Pages 在 2026-12-17 已上線並使用 Google 教師登入；本稿僅保留當日更早的 Cloudflare Access 登入程式，不能直接覆蓋正式站。以下為原部署草稿的說明，僅可用於獨立測試，不可重建現有正式 D1 或替換金鑰。

- 靜態網站目錄：`public/`，首頁轉到 `/game/`；教師頁 `/teacher/`。
- Pages Function：`functions/api/[[path]].js`，沿用原 API，D1 綁定名 `DB`。
- `server/cloudflare-identity.mjs` 在所有 API 請求上清除訪客偽造的教師身分標頭，只有驗證 Cloudflare Access JWT 的簽章、發行者、受眾及有效時間後才加入教師身分。
- 必要環境設定：`ACCESS_TEAM_DOMAIN`（例如 `https://<team>.cloudflareaccess.com`）、`ACCESS_AUD`、`RECESS_TEACHER_EMAIL`、至少 32 字元的 `CLASSROOM_SECRET`。真值只能放在 Pages 設定，不提交至 GitHub。
- 獨立 D1 依序套用 `drizzle/0000_classroom.sql`、`0001_recess.sql`、`0002_recess_bonus.sql`、`0003_recess_clear.sql`。初次為空庫，勿把正式學生資料放進測試環境。
- 須在 Cloudflare Access 設定教師登入與允許名單，並確認 Pages Functions 能取得 Access JWT。未完成前，教師 API 會拒絕訪客；靜態教師頁可見但無法取得資料。
- 題圖照片及電影畫面尚未列入此副本，請取得再散布權利或替換為原創圖後才對外使用。

## 指定發行位置

預定網址為 https://north-america-knowledge-tycoon.pages.dev/game/ ，實際啟用狀態請以 Cloudflare 回報為準。

1. 在個人帳號建立名為 `north-america-knowledge-tycoon` 的 Pages 專案，正式分支使用 main。用獨立 D1 套用上述四個檔案，將正式環境的 DB 指向新資料庫。
2. 同一個 Cloudflare Access 應用程式涵蓋 /teacher、/teacher/*、/api/me、/api/teacher/*，只允許指定教師。學生 /game/ 和學生 API 維持公開。填入上方四項設定。
3. 在本目錄執行 npm ci 後執行 npm run pages:deploy。這會一併編譯 functions 目錄。請勿直接上傳整份原始碼 ZIP 至靜態網站目錄。
4. 以無痕視窗檢查學生入口及教師權限。登入核准帳號後以測試場次確認教師功能。新資料庫不會顯示舊站點數。
