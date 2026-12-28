# 掃描期間資料庫被鎖住（SQLITE_BUSY）

## 根因（2026-12-24）

- `runManualScan` 用一個 transaction 包住全部專案的「讀 log＋讀文件＋寫入」，第一次寫入後就一直握著寫入鎖，直到所有檔案讀完。
- 私人 DB 複本＋真實 scan worker 實測：寫入鎖連續 75.7 秒；`busy_timeout` 只有 5 秒，期間背景續跑檢查、Core API 的寫入都會失敗。
- 第二個成因：該 transaction 是 deferred（先讀後寫）。若讀到第一次寫入之間有別的程序 commit，SQLite 會立刻回 `database is locked`，不等 `busy_timeout`，整次掃描失敗。

## 契約

1. 讀 log、讀文件、讀 `.git/worktrees` 都在寫入 transaction 之外。
2. 掃描結果以一個短的 immediate transaction 寫入；任何 provider 失敗時 sessions／token／docs 都不寫入。
3. 寫入前重新確認專案：讀檔期間被隱藏、暫停、刪除或換路徑的專案不寫入。
4. 解析快取寫入遇到鎖只略過（下次重讀），不讓掃描失敗；其他錯誤照常拋出。

## 測試

- [x] `core/test/scans.test.ts`「掃描讀檔期間不佔住資料庫」4 項；修正前 4 項全部失敗。
- [x] `core/test/claudeSessionResume.test.ts`：送出前資料庫被鎖只會延後續跑，解鎖後只送一次（確認既有行為，修正前即通過）。

## 複本實測

| | 修正前 | 修正後 |
|---|---|---|
| 最長連續鎖定 | 75,703 ms | 372–924 ms（3 次） |
| 新舊同時執行的總時間 | 96.1 秒 | 96.2 秒 |

進度讀取（`progressReaderWorker`）最長鎖定 27 ms，不需修改。

## 殘餘風險

- 專案搜尋的 transaction 內仍有少量檔案檢查（複本實測最長 87 ms）；外接碟沒有回應時可能拉長。
- 尚未在安裝版驗證。
