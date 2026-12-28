# Antigravity 預設模型修復

## 範圍與根因

General：修復既有「Default (CLI config)」選項的執行語意，沒有新增授權或資料隔離行為。
測試深度 Level 3；Owner 真實 CLI smoke 與獨立黑箱 QA 必須完成。
原本 UI 選擇預設模型後仍固定傳入 Gemini 3.5 Flash，已不在目前 CLI 模型清單；因此健康探測失敗而整輪 fallback。

## 驗收

- [x] 明確選擇 Default (CLI config) 時不傳 --model，包含存在舊環境變數的情況。
- [x] 未設定或空白模型、且沒有環境覆寫時，不傳 --model。
- [x] 明確指定模型仍以獨立 argv 傳入；未提供 model 時保留非空環境覆寫。
- [x] 新資料庫的 Antigravity 預設值改成 Default (CLI config)，既有手動設定不被自動遷移。
- [x] 真實 Antigravity 不指定模型可回覆健康探測及簡短測試摘要。
- [x] 獨立 QA 以假 CLI 程序確認真正收到的參數，檢查預設與指定模型。

## 部署與資料

本機設定更新與 App 安裝需要使用者明確授權。歷史日記不自動覆寫。
本項修復不把排程 success 解釋為 AI 成功，驗證需查看 agent_id 與 fallback_report。

## 2026-10-04 驗證紀錄

- 先新增失敗測試：舊 runner 仍傳 --model、舊設定預設固定 3.5，共兩項失敗；修正後 52 項相關測試通過。
- 完整 Core 41 檔案／441 測試、前端 86 測試通過；Core typecheck、OpenSpec strict 2/2、diff check 通過。未設定 lint 指令。
- Owner 真實 AI smoke：沿用 CLI 預設，以無私人內容的測試資料產生三段摘要；6.5 秒完成，agent_id=antigravity-cli，fallback_report=null。
- 獨立 QA：實際 fake-CLI 子程序的 7 個參數情境及 3 個記憶體資料庫情境均通過；無真實 AI 呼叫或 production 寫入。
- 安裝包經 package:mac 完成，內含 Node 22，通過 ad-hoc 簽章與既有 release verifier；不是 Developer ID 公證版本。
- 使用者確認繼續後，本機 App 已更新，保留舊 App 與私有 SQLite 備份；透過正式 Settings API 將指定模型改為 Default (CLI config)，讀回確認。
- 安裝後兩個 Core service 檔案與本次原始碼 SHA-256 相同，背景服務重新啟動以清除舊探測冷卻。

## 限制

- CLI 預設交由 Antigravity 自己管理，不保證永遠選最新或特定價位模型。
- 歷史 fallback 日記保持不變；排程 success 與 ai_generated 狀態的既有語意沒有在本次改寫，仍需以 fallback_report 與 provider_success 判斷 AI 是否成功。
- 本次沒有新增模型清單同步；手動固定模型的使用者仍需處理模型下架。

- 安裝版正式 API 實測：2026-10-04 本專案當日日記原本不存在；regenerate 回 HTTP 200，24.3 秒，資料庫保存 1,342 字元，fallback_report=null。沒有覆寫歷史日記。
