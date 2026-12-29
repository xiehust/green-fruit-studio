// 界面启动用的脚本或样式没下载下来时，自动刷新再试，不行就写明，不会一直是空白。
// 换网络、开关 VPN 的那一下，浏览器会中断正在下载的文件，而且只有刷新才会重新下载。
// 单独成一个文件，是因为内容安全策略不允许写在网页里的脚本。不能用 import，它要在别的脚本之前就能用。
(() => {
  const KEY = 'start-retries';
  const MAX_RETRIES = 2;
  const WAIT_MS = 500;
  let failed = false;

  const root = () => document.getElementById('root');
  const isNeededToStart = (target) =>
    (target instanceof HTMLScriptElement && target.type === 'module') ||
    (target instanceof HTMLLinkElement && target.rel === 'stylesheet');

  function explain() {
    const box = document.createElement('div');
    box.className = 'load-failure';
    box.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = '页面没有下载完，可能是网络断了一下。';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button';
    button.textContent = '刷新';
    button.addEventListener('click', () => location.reload());
    box.append(text, button);
    // 放在界面外面：只是样式没下载下来时，界面照样会显示，不能盖掉这段说明。
    document.body.prepend(box);
  }

  // 下载失败的事件不冒泡，要在捕获阶段听。
  addEventListener(
    'error',
    ({ target }) => {
      // 界面已经显示出来的，不刷新，里面可能有没保存的内容；没下载下来的那一页由 PageBoundary 说明。
      if (failed || !isNeededToStart(target) || root()?.hasChildNodes()) return;
      failed = true;
      let retries = MAX_RETRIES;
      try {
        retries = Number(sessionStorage.getItem(KEY));
        sessionStorage.setItem(KEY, String(retries + 1));
      } catch {
        // 浏览器禁止记录时，数不了次数，就不自动刷新，免得一直刷新下去。
      }
      if (retries < MAX_RETRIES) setTimeout(() => location.reload(), WAIT_MS);
      else if (document.readyState === 'loading') addEventListener('DOMContentLoaded', explain);
      else explain();
    },
    true,
  );
  addEventListener('load', () => {
    if (failed) return;
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // 同上。
    }
  });
})();
