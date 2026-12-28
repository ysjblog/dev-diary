# 進度卡片為什麼卡在「待確認」：原因統計

調查對象：2026-12-18 23:48 的預覽資料庫複本（程式碼約為 commit 898a7ee），只讀、未動原檔。
方法：用真正的 `buildProgressSnapshot` / `calculateProgressStatus` 對每張卡片跑一次，讀它回報的 `missing_evidence`（沒達標的規則代碼）。what-if 是「把該規則拿掉後，剩下沒有任何其他阻擋的卡片數」，逐張用真資料算出來，不是猜的。嚴格規則本身沒有改。

## 一句話結論

`done` 的條件是 9 條規則「全部」同時成立；107 張待確認卡片裡，絕大多數同時被 3 條以上規則擋住，所以單獨放寬任何一條，幾乎都不會多出 `done`（最多 +5）。最大的單一原因是「沒有辨識到任何測試紀錄」。

## 數字總覽

- 資料庫存活卡片 172 張；看板實際顯示 169 張（另 3 張 in_progress 卡片因沒有任何「工作型」turn 被看板過濾掉，不影響結論）。
- 看板分布：done 1、needs_confirmation 107（與資料庫相符）、in_progress 54、not_started 7。
- 107 張待確認卡片中，其中 13 張 AI 已回報「完成」（`completion_reported`）。

## 待確認 107 張：原因 → 張數 → 單獨拿掉該規則會多幾張 done

| 規則代碼 | 白話意思 | 被擋張數 | 單獨拿掉可多出 done |
|---|---|---|---|
| no_passing_test | 最後一次測試不是「通過」（或根本沒記錄到測試） | 67 | 5 |
| work_remains | AI 最後一則回覆自己說「還有事沒做完」 | 54 | 2 |
| code_changed_after_tests | 最後一次改程式之後沒有再跑測試 | 53 | 0 |
| code_changed_after_commit | 最後一次改程式之後沒有再 commit | 51 | 1 |
| edit_records_unknown | 有某個 turn 看不出有沒有改過檔（edit_state 為 unknown，或 possible 但沒時間） | 46 | 2 |
| no_certain_commit | 找不到「確定屬於這張卡」的 commit | 35 | 0 |
| failed_test_not_rerun | 有失敗／inconclusive 的測試，之後沒有在同分支同指令通過 | 32 | 0 |
| not_yet_grouped | 卡片分組還是 provisional（暫定） | 16 | 0 |
| openspec_tasks_unticked | 對應的 OpenSpec tasks.md 還有沒勾的項目 | 5 | 0 |

單獨拿掉任一規則合計只能救 10 張（5+2+1+2）。

### 組合 what-if（拿掉一整組規則）

| 拿掉哪些規則 | 多出 done |
|---|---|
| 測試三條（no_passing_test、failed_test_not_rerun、code_changed_after_tests） | 7 |
| commit 兩條（no_certain_commit、code_changed_after_commit） | 1 |
| 測試三條 + commit 兩條 | 22 |
| 以上 + edit_records_unknown | 36 |
| 再加 work_remains、openspec_tasks_unticked、not_yet_grouped（即全部） | 107 |
| 只拿掉 not_yet_grouped + edit_records_unknown | 6 |

意思是：要讓 107 張卡片「絕大部分」變 done，必須同時放寬測試、commit、edit 三類，而且仍有 71 張要靠「AI 自己說還有沒做完 / 任務沒勾 / 分組」才擋得掉。

### 只被「一條」規則擋住的 10 張（最接近 done）

| 卡片 id | 專案 | 唯一原因 | AI 已回報完成 |
|---|---|---|---|
| 251、252、253 | 專案B | no_passing_test | 是 |
| 285 | 專案G | no_passing_test | 是 |
| 315 | 專案O | no_passing_test | 否 |
| 260 | 專案E | code_changed_after_commit | 否 |
| 314、317 | 專案O | edit_records_unknown | 是 |
| 303、309 | 專案O | work_remains | 否 |

## 各專案 × 原因（待確認 107 張，數字為被該規則擋住的張數，一張可被多條擋）

| 專案 | 卡片數 | no_passing_test | work_remains | code_changed_after_tests | code_changed_after_commit | edit_records_unknown | no_certain_commit | failed_test_not_rerun | not_yet_grouped | openspec_tasks_unticked |
|---|---|---|---|---|---|---|---|---|---|---|
| 專案O | 18 | 5 | 12 | 5 | 5 | 11 | 4 | 4 | 0 | 0 |
| 專案G | 16 | 16 | 11 | 11 | 10 | 4 | 10 | 1 | 0 | 0 |
| Development log | 15 | 6 | 1 | 1 | 2 | 14 | 1 | 9 | 13 | 1 |
| 專案E | 14 | 5 | 6 | 13 | 13 | 3 | 0 | 6 | 0 | 0 |
| 專案B | 12 | 12 | 3 | 8 | 6 | 3 | 5 | 2 | 0 | 0 |
| 專案L | 11 | 11 | 7 | 10 | 10 | 2 | 10 | 0 | 0 | 0 |
| 專案C | 10 | 6 | 8 | 1 | 1 | 3 | 1 | 6 | 0 | 1 |
| 專案F | 5 | 3 | 5 | 1 | 2 | 3 | 2 | 2 | 0 | 3 |
| 專案H | 3 | 1 | 0 | 0 | 0 | 3 | 0 | 2 | 3 | 0 |
| 專案K | 2 | 1 | 1 | 2 | 1 | 0 | 1 | 0 | 0 | 0 |
| 專案A | 1 | 1 | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 0 |
| 合計 | 107 | 67 | 54 | 53 | 51 | 46 | 35 | 32 | 16 | 5 |

## 各原因的細節與例子

### 1. no_passing_test（67）
拆解（逐張檢查）：
- 57 張「整張卡完全沒有任何被辨識的測試紀錄」（其中 56 張有改過程式、25 張已有確定 commit）。
- 5 張最後一次是 inconclusive、4 張最後一次是 failed、1 張最後一次 passed 但沒有 command_hash（算不出「同一個指令」）。

例子：
- id 212（Development log）：1 個 turn，已回報完成，但沒有任何測試紀錄、沒有 commit。
- id 137（Development log）：5 個 turn，有改程式，零測試紀錄。
- id 117（Development log）：43 筆測試紀錄，最後一筆是 inconclusive，所以不算通過。
- id 15（Development log）：最後一筆 passed 但沒有 command_hash。

注意：測試只靠指令字面辨識（vitest / jest / pytest / npm test / cargo test / go test / swift test / node --test / xcodebuild test 等，見 core/src/services/turnExtraction.mjs 的 `isTest`）。資料庫只存指令的雜湊，看不到原始指令，所以無法確認那 57 張是「真的沒跑測試」還是「跑了但指令寫法沒被辨識」。這是最需要下一步驗證的點（見風險）。

### 2. work_remains（54）
來自卡片的 claims：52 張有 `remaining` 類、11 張有 `not_started` 類主張，且引文出現在最新 turn 的回覆裡。
例子（引文縮短）：
- id 212：「完整驗收仍待 Owner 在可監聽的環境重跑」
- id 219（專案K）：「本地 main 比遠端多 2 個 commit…還沒…」
- id 231（專案F）：「push、merge、在正式資料庫套用 migration…」
- id 230（專案F）：「正式站還沒切換過去…」
這些有些是真的沒完成，有些是「剩下只有人類閘門（push / merge / deploy）」，規則目前把兩者一視同仁。

### 3. code_changed_after_tests（53）與 code_changed_after_commit（51）
最後一次改檔時間晚於最後一次測試／最後一次 commit。
例子：id 212（最後改檔 2026-12-13，沒有 commit）、id 221（專案K，最後改檔 2026-11-10，沒有 commit）、id 142（Development log，最後改檔 2026-09-25，有 5 個 commit 但都早於最後一次改檔）。
這兩條多半與 no_certain_commit、no_passing_test 同時出現（最常見的組合：這 4 條 + work_remains 共 15 張、不含 work_remains 11 張）。

### 4. edit_records_unknown（46）
這 46 張卡片都至少有一個 turn 的 edit_state 是 `unknown`（指令完全看不出來、或缺指令內容），或 `possible` 但沒有時間點（碰到無法分類的 shell 指令）。
例子：id 211（Development log，79 個 turn，其中 8 個 unknown、68 個 possible）；id 212、id 1（各只有 1 個 turn，unknown）。
對照：資料庫裡「可由檔案工具確定的改檔」(`known`) 有時間點時，不會被這條擋。

### 5. no_certain_commit（35）
35 張都是「卡片所屬的 turn 完全沒有任何 commit 連結」。集中在 專案G（10）、專案L（10）、專案B（5）、專案O（4）。
值得注意：這些專案在資料庫裡其實有不少「uncertain」commit（例如 專案A 專案 0 個 certain、35 個 uncertain；專案L 2 certain、9 uncertain；專案G 8 certain、22 uncertain），但 uncertain 不算數，也沒連到卡片。這是「辨識不出已完成的部分」的另一個來源。

### 6. failed_test_not_rerun（32）
30 張：同分支、同指令的最近一次是 failed（19）或 inconclusive（11），之後沒有同分支同指令的 passed。2 張：擋住的那筆紀錄缺 command_hash 或缺 branch，所以永遠無法被後來的 passed「覆蓋」。
例子：id 142（最近一次 failed，之前 passed_count 86）、id 141（4 筆測試，最近一次 failed）、id 211（347 筆測試紀錄，最近一次 inconclusive）。
推測：長期反覆測試的卡片，只要最後一筆是 inconclusive（例如被中斷或輸出無法判讀）就會被卡；規則是「最新一次不能是非 passed」。

### 7. not_yet_grouped（16）
全部 16 張同時也被其他規則擋住，單獨因為 provisional 而卡住的是 0 張。其中 15 張同時被 edit_records_unknown 擋住，另 1 張被 no_passing_test 擋住（Development log 13、專案H 3）。資料庫總共有 54 張 provisional 卡片，其中 16 在待確認、17 在 in_progress。

### 8. openspec_tasks_unticked（5）
專案C 1、專案F 3、Development log 1。此為執行當下讀取專案目前磁碟上的 tasks.md，結果可能與 12/18 當時不同。

## 次要：in_progress 54 張

| 規則代碼 | 被擋張數 | 單獨拿掉可多出 done |
|---|---|---|
| no_certain_commit | 52 | 0 |
| no_passing_test | 46 | 0 |
| code_changed_after_commit | 36 | 0 |
| code_changed_after_tests | 33 | 0 |
| not_yet_grouped | 17 | 0 |
| turn_unfinished | 15 | 0 |
| edit_records_unknown | 15 | 0 |
| failed_test_not_rerun | 12 | 0 |
| work_remains | 11 | 0 |
| openspec_tasks_unticked | 10 | 0 |

in_progress 的本質是「最新 turn 未結束，或沒有 commit 也沒有 AI 完成主張」（程式 `calculateProgressStatus` 的歸類條件），不是只差一條規則：沒有任何一張卡片單獨靠拿掉一條規則就能變 done。最常見組合：「沒 commit + 沒通過測試 + 有未勾 tasks + turn 未結束」10 張、「沒 commit + 沒測試 + 改檔晚於兩者」10 張。專案以 專案I（15）、Development log（15）、專案H（8）最多。

各專案分布：

| 專案 | 卡片數 | no_passing_test | work_remains | code_changed_after_tests | code_changed_after_commit | edit_records_unknown | no_certain_commit | failed_test_not_rerun | not_yet_grouped | openspec_tasks_unticked | turn_unfinished |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Development log | 15 | 10 | 0 | 7 | 10 | 4 | 14 | 7 | 11 | 3 | 6 |
| 專案I | 15 | 14 | 5 | 15 | 15 | 4 | 15 | 1 | 0 | 0 | 0 |
| 專案H | 8 | 7 | 0 | 0 | 0 | 1 | 7 | 1 | 5 | 3 | 4 |
| 專案M | 3 | 3 | 1 | 3 | 3 | 1 | 3 | 2 | 0 | 0 | 0 |
| 專案F | 2 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 2 | 2 |
| 專案J | 2 | 2 | 1 | 2 | 2 | 1 | 2 | 0 | 0 | 0 | 1 |
| 專案L | 2 | 2 | 2 | 1 | 1 | 1 | 2 | 0 | 0 | 0 | 0 |
| 專案N | 2 | 2 | 1 | 2 | 2 | 1 | 2 | 0 | 0 | 0 | 0 |
| 專案K | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 1 | 1 |
| 專案B | 1 | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 0 | 0 |
| 專案G | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 1 | 1 |
| 專案D | 1 | 0 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 0 |
| 專案O | 1 | 1 | 1 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 0 |
| 合計 | 54 | 46 | 11 | 33 | 36 | 15 | 52 | 12 | 17 | 10 | 15 |

## 風險與不確定處

1. 看不到原始測試指令（只存雜湊），所以「57 張沒有測試紀錄」可能含「指令未被辨識」的誤判，需要對照原始 session log 抽樣驗證。
2. what-if 只算「拿掉規則後 missing 是否為空」；實際放寬規則時，`reported`、`completion_reported`、與 `displayedProgressStatus`（使用者拒絕後重算）可能另有影響，這裡沒有模擬。
3. openspec_tasks_unticked 與 tree_clean_at 是以執行當下的磁碟狀態計算，與 12/18 當時可能略有差異；其餘規則只依資料庫內容。
4. 本調查沒有觸碰規則本身；任何放寬（例如把 work_remains 的「只剩人類閘門」分開、或讓 uncertain commit 可確認）需由使用者決定。

## 抽查：沒有測試紀錄的卡片（2026-12-21）

資料：預覽資料庫的副本，三個專案重新分組之後的狀態。畫面上共 160 張卡：已完成 1、待確認 116、進行中 38、未開始 5。
待確認裡有 66 張完全沒有測試紀錄。這 66 張全部對回原始對話，不是只抽樣。以下只寫卡片編號，不寫對話內容。

| 結果 | 張數 | 卡片 |
|---|---|---|
| 真的跑過測試，程式沒認出來 | 20 | 212、231、237、245、246、251、252、253、255、287、288、289、318、343、345、346、356、358、362、363 |
| 沒找到測試指令 | 46 | 其餘；依內容人工判斷，約 10 張改了程式，約 36 張是清理、匯入資料、文章、規格或問答 |

限制：212、346 的最後結果無法確定是通過；328 有 3 個回合的原始對話檔已不存在；「約 10／約 36」是人工判斷，不是程式算的。

### 為什麼沒認出來

`core/src/services/turnExtraction.mjs` 的 `isTest` 只認固定開頭的指令，漏了：

- 測試指令前面有環境變數，例如 `PATH=… npx vitest run`。
- 用完整路徑執行，例如 `engine/.venv/bin/python -m pytest`、`node node_modules/vitest/vitest.mjs run`。
- 包在括號裡，例如 `(npm test | tail)`。
- `python3 -m unittest` 不在清單內；`summary()` 也不認得它的結果格式（`Ran 368 tests … OK`）。

### 只放寬測試辨識的模擬結果

在副本上用放寬後的規則重讀 121 個 Claude 對話檔（2026-09-22 之後的回合）：沒有測試紀錄的待確認卡 66 → 49，**已完成仍是 1**。
其中不少改由 `failed_test_not_rerun` 擋住：先看到測試失敗、修好後改跑完整測試是正常流程，但現行規則要求「同一條指令」重新通過才算數。
這是刻意設計且有測試保護，放寬與否由使用者決定。模擬只有概略規則，不是可以直接採用的修正。

### 另外發現：壓縮的 Codex 對話讀不到

Codex 的舊對話檔是 `.jsonl.zst` 壓縮格式，而 `core/src` 沒有任何讀取 `.zst` 的程式。
90 天內（2026-09-22 起）DevDiary 已知的 Codex 對話有 774 個，其中 744 個已壓縮。暫時解壓後重讀：
137 個對話含工作回合、但資料庫裡一個回合都沒有，共 709 個回合，其中 219 個有測試紀錄（用放寬後的規則計算）。
資料庫裡的 Codex 回合最早只到 2026-11-28。所以這段期間的 Codex 工作有一部分完全沒有出現在卡片上。
137 個裡有 73 個屬於同一個自動化專案，可能含排程自動觸發的對話，未逐一確認。
