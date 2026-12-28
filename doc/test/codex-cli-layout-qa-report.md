# QA Black-Box Report

- Environment: macOS；使用 <installed-app>/Contents/Resources/core/node/bin/node 與 --import tsx。
- Revision / HEAD SHA: ce2f927f184c15c1ffc3dd54e091b077f60ffbb2；以下 source hashes 綁定實際工作目錄內容。
- Timestamp: 2026-10-04T15:35:46.154Z
- Target URL / public entry: resolveCodexDesktopCliPath、createCodexCliResumeDispatcher。
- Test depth: Level 4；本報告涵蓋封包指定 runtime 與獨立 QA。
- Owner / QA Worker identity: /root / /root/cli_discovery_qa
- Independence method: 獨立 no-fork agent；未讀實作內容、diff 或 Owner 測試結論；依 Work Packet 與公開回傳合約驗證。
- Bounded lens used: 檔案候選搜尋與隔離 dispatch 公開行為；真實 CLI 僅查版本及 queue 說明。
- Result: PASS；20 / 20 assertions 通過。

## Scenarios
- [PASS] bundled array 優先於 configured/fallback；保留 legacy single string；取第一個 executable regular file。
- [PASS] 缺少、不具執行權限、directory、dangling symlink 均略過；有效檔案 symlink 可用。
- [PASS] bundled 無效時取 configured；兩者無效時依序取 fallback；全無候選回傳 undefined。
- [PASS] 真實預設 resolver 找到可執行 regular file；--version 回傳 codex-cli 0.160.0；queue --help 成功。
- [PASS] resolver 指向隔離 fake CLI，dispatcher 實際传入精確 queue --thread 0190abcd-ef00-7000-8000-000000000001 --message 繼續；CODEX_HOME 為 realpath 臨時目錄。
- [PASS] 精確單行換行回條回傳 accepted true / queued。
- [PASS] 無結尾換行、錯誤 thread、額外 stdout、空回條均回傳 accepted false / codex_resume_queue_receipt_invalid。

## Evidence
- Screenshots: 非 UI 工作，不適用。
- Commands / artifacts: check.mts、results.json（本目錄）；執行 node --import tsx /tmp/devdiary-cli-discovery-qa/check.mts，退出碼 0。
- Console errors: 無。
- Network/API errors: 未呼叫網路或真實 queue。
- backgroundRunner.ts SHA-256: a04c12eeae56eba8b68fe7f40e28789368aafb9595dcb6dc346e2175048db859
- codexDesktopResumeEngine.ts SHA-256: 5543785d93a1c0b701f64ff1357d4630db749967ad31906e1592abc1f32be9e2

## Findings
- Severity: 無失敗。
- Reproduction steps: 執行上述 check.mts；每次建立新的隔離 fixture。
- Expected / Actual: 20 項均一致。

## Residual Risk
- 真實 app queue 接收、已安裝 DevDiary 更新及端到端自動接續未在授權範圍，本結果不證明這些行為。
- 未讀取真實 session、credential、runtime DB；未修改產品檔案，未傳送真實訊息。
- 本報告只綁定列出的檔案 hash；Owner 仍需確認後續 revision 未漂移並整合其他必要檢查。

## Candidate App 補充驗證
- Timestamp: 2026-10-04T15:36:58.570Z
- 使用候選 App 自帶 node 與 tsx 載入候選 App 公開 resolver，退出碼 0。
- candidate source SHA-256 與上述 backgroundRunner.ts 一致。
- 回傳 /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex；確認 regular file 與 executable。
- 實際 --version 回傳 codex-cli 0.160.0；queue --help 退出碼 0；兩者 stderr 均空。
- 補充 5 個檢查通過：resolver 成功、候選來源 hash 一致、檔案可執行、版本查詢成功、queue 說明查詢成功。
- 證據：candidate.mjs、candidate-results.json。未安裝或啟動 candidate GUI。
