---
openspec_level: o3
template_version: owner-workflow/v1
change: correct-token-accounting
reasons: destructive_migration
---
# High-risk Tasks: correct-token-accounting

- [x] 使用者同意改寫歷史、合併、打包、安裝
- [x] 規格獨立審查
- [x] 先寫失敗測試（計算規則、升級、重掃、中斷）
- [x] 實作
- [x] 副本升級與重掃，以獨立腳本逐段核對
- [x] 全套測試與 build
- [x] 最終獨立審查（首輪 REJECT，修正後 APPROVE）
- [x] 合併、備份、安裝、讀回
