# Cloudflare Pages 外部部署與認證復原（v0.15.7）

正式網址：https://north-america-knowledge-tycoon.pages.dev/game/；教師端：https://north-america-knowledge-tycoon.pages.dev/teacher/。

v0.15.7 沿用原有 D1 與 Google 設定，無需執行資料庫遷移。新教師頁建立場次時指定 cardEdition 157，學生端通訊版本為 15。既有場次可用新版學生頁接續。

v0.15.6 合併 v0.15.2 重建備份的 D1 設定機制，保留新版教室版面與頒獎功能。2026-12-25 已完成正式部署，Google 教師登入與既有場次、紀錄讀取均已實測。兩組學生與頒獎輪播測試使用獨立預覽資料庫。

## 認證與資料

- Pages 綁定 `DB`：正式站沿用既有 D1；預覽使用獨立、無真實學生資料的 D1。
- `GOOGLE_CLIENT_ID`：原 Google OAuth 網頁應用程式 Client ID；Google Cloud OAuth 必須允許環境的 JavaScript origin。
- `TEACHER_EMAIL_SHA256`：授權教師信箱小寫後 SHA-256 雜湊，以逗號分隔。設為 secret，不提交真實值。未設定時才採用 `TEACHER_ALLOWED_EMAILS`。
- 課堂原始金鑰由既有 `na_settings`（id=1）讀取，不重新產生、不輸出；教師新版 Cookie 金鑰以 HMAC 獨立衍生。仍有效的舊版教師 Cookie 需經原金鑰、來源、有效期及白名單驗證。
- 維持既有共用教師房間 ID `na-shared-teachers-v1`。
- 正式站不得設定 `ALLOW_EMPTY_DB_INIT=true`；無效或遺失的設定一律停止服務，不重建 D1。全新隔離測試 D1 才可明確開啟初始化。

## 測試與部署

1. Node.js 22.13+，執行 `node --test tests/*.test.cjs tests/*.test.mjs`。
2. `npm run pages:build` 產生 `dist-pages/`，其中 `_worker.js` 是完整 Pages Advanced Mode Worker，不含正式秘密。
3. 將 `dist-pages/` 內容部署至獨立 Preview；預覽 Google OAuth origin 必須獨立加入授權。檢查登入、拒絕未授權帳號、舊房間身分相容、新房間流程、學生報到、擲骰與排行、下課同步。
4. 正式站先唯讀確認既有 D1 的 `na_settings` 有效性、房間及紀錄筆數；不得讀出金鑰、清理或重建正式資料。保留舊 deployment 作為 rollback。
5. 唯有預覽測試成功且設定正確，才可更新正式站。部署後核對教師登入、房間、既有學生紀錄、學生頁；異常即 rollback。此公開副本未含第三方題圖照片及電影畫面，部署前應確認合法素材。
