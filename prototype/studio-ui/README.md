# 界面原型（用完即弃）

2026-12-29 用来和主人定版式的原型，结论已经写进 `main` 的 `docs/design.md`，图在 `docs/mockups/`。**不合并进 `main`，也不照搬代码**，正式界面要按产品的要求重写。

- `studio-ui.html`：直接用浏览器打开，底部切换页面和深浅色，左右方向键翻页。
- `styles.css`：颜色变量、间距和字号，深色和浅色各一套。
- `page-*.mjs`：每页的结构。`lib.mjs` 是外框、步骤条和小组件。
- `art.mjs`：占位插画，全部由程序画出。

重新出图：`npm i && npx playwright install chromium && npm run art && npm run shoot`，结果在 `out/`。
