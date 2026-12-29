/**
 * 执行一次操作，结束后把焦点放回原来的按钮。操作途中按钮会禁用，浏览器这时会丢掉焦点，
 * 用键盘的人就得从头再走一遍。途中已经去了别处的，不抢回来。
 */
export async function keepFocus(action: () => Promise<void>) {
  const before = document.activeElement;
  await action();
  // 等界面更新好、按钮重新能用之后。
  setTimeout(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (before instanceof HTMLElement && before.isConnected && lost) before.focus();
  }, 50);
}
