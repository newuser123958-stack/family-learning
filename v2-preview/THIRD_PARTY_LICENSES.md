# THIRD_PARTY_LICENSES.md — 第三方套件與授權清單

| 套件名稱 | 固定版本 | 用途 | 授權條款 | 查證來源 | 是否打包進正式執行期 |
| :--- | :---: | :--- | :---: | :--- | :---: |
| `page-flip` (StPageFlip) | `2.0.7` | 擬真紙張折角與翻頁引擎（HTML 模式） | **MIT License** | `node_modules/page-flip/LICENSE`（Copyright (c) 2020 Nodlik）與 `vendor/page-flip-2.0.7.LICENSE` | 是（`vendor/page-flip-2.0.7.browser.js`） |
| `playwright-core` | `1.51.1` | 開發期本機 Chrome 自動化驗收與截圖 | **Apache-2.0** | `node_modules/playwright-core/LICENSE` | 否（僅 `devDependencies`） |

> 本專案不使用 Turn.js（授權不明且停止維護）或 DearFlip（CC BY-NC-ND 4.0 禁止商用與衍生修改）。
