# Cloudflare Pages 外部部署與認證復原（v0.15.4）

正式網址： https://north-america-knowledge-tycoon.pages.dev/game/ ；教師端： https://north-america-knowledge-tycoon.pages.dev/teacher/ 。

本版以保存的 v0.15.3 修正稿為基礎，重新實作 Google Identity Services 教師登入。**GitHub 原始碼與測試通過，不代表已正式部署。** 正式發行前須完成下述設定、隔離預覽、備份／回復規劃與真實帳號驗證。

## 認證設定

在 Pages 對應環境的 Variables and Secrets 設定以下項目，真實值不寫入 GitHub：

| 名稱 | 用途 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Google OAuth 網頁應用程式的 Client ID；在 Google Cloud 設定該環境的 Authorized JavaScript origin |
| `TEACHER_ALLOWED_EMAILS` | 逗號分隔的教師 Google 信箱白名單 |
| `TEACHER_ID_STYLE` | 正式站沿用歷史房間所有權格式 `shared`；其他獨立站可用預設 `google-sub` |
| `TEACHER_SHARED_ID` | 正式場次既有共用教師 ID（唯讀查詢確認為 `na-shared-teachers-v1`），只有 shared 模式需要 |
| `TEACHER_SESSION_SECRET` | 教師登入專用、至少 32 字元的隨機 secret，與 CLASSROOM_SECRET 不同 |
| `CLASSROOM_SECRET` | 學生遊戲與下課同步票券的既有 secret，**不擅自替換** |
| `DB`（D1 binding） | 正式環境沿用原資料庫；隔離預覽應使用新的測試資料庫，禁止使用真實學生資料 |

伺服器驗證 Google ID token 的公鑰簽章、issuer、audience、時效、nonce、email_verified、白名單，非 Gmail 教師帳號還要求 Google Workspace hosted domain 與信箱網域相符。憑證只發給網站的同源 HttpOnly、Secure、SameSite Cookie；預覽與正式環境使用不同登入 secret。Google 登入本身不需要 OAuth Client Secret。

## 獨立測試

1. Node.js 22.13 或更新版本；執行 `node --test tests/*.test.cjs tests/*.test.mjs`。
2. 測試資料庫依序套用 `drizzle/0000_classroom.sql`、`0001_recess.sql`、`0002_recess_bonus.sql`、`0003_recess_clear.sql`，只使用虛構學生及教師。
3. `npm run pages:build`（不需安裝第三方相依）生成 `dist-pages/`；其中 `_worker.js` 是 Cloudflare Pages Advanced Mode 的完整 API Worker，既有靜態資源同目錄；不可下載或提交真實 secrets。
4. Cloudflare Dashboard 的 Pages Create Deployment 選 Preview，上傳 `dist-pages/` 內容（可打包 ZIP）；或用 Wrangler `wrangler pages deploy dist-pages --project-name=north-america-knowledge-tycoon --branch=auth-recovery`。Preview 不得綁正式 D1。
5. 在 Google Cloud OAuth 設定預覽實際網址的 JavaScript origin；測試允許／拒絕帳號、登入／登出、教師建立／暫停／結束獨立測試房間、學生報到、擲骰、榮譽榜與下課版同步。無真實 Google 登入測試不得視為正式認證成功。

## 正式部署

1. 在 Cloudflare 保留現有 production deployment（可用 rollback 立即回復）。唯讀確認現有房間狀態及紀錄筆數；不得清除、重建或遷移原 D1。如果必須換 CLASSROOM_SECRET，先讓站長確認影響並安排無學生遊玩時切換。已持有有效學生 token 的裝置仍可正常讀取原房間，但需要重簽的換機碼及下課票券可能須重新取得；前端會保留待同步作答並重試。
2. 只在正式環境設定正確 Google Client ID、白名單及原共用教師 ID，教師 secret 與學生 secret 必須獨立。勿將測試 D1 或測試秘密設定到 Production。
3. 選 Production 上傳相同已測試的 `dist-pages/`（使用 dashboard 直接上傳方式支援 `_worker.js`），或使用 `npm run pages:deploy`（需先 npm ci、Wrangler 與正確 Cloudflare 帳號）。
4. 驗證正式教師登入、舊房間可讀、原學生紀錄數量不變，以及新版學生頁。切勿和正在進行的課堂一同測試；若有異常立即回復舊 deployment。

題圖照片及電影畫面未收錄在此公開副本，若正式站另有合法授權素材，必須補齊，不可從外部擅自取得或重建。
