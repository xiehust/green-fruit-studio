// 在画出第一帧之前定好深色还是浅色，免得先闪一下另一种。
// 单独成一个文件，是因为内容安全策略不允许写在网页里的脚本。之后的切换在 src/theme.ts。
try {
  if (localStorage.getItem('theme') === 'light') document.documentElement.dataset.theme = 'light';
} catch {
  // 浏览器禁止读取时，用默认的深色。
}
