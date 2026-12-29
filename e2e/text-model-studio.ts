/**
 * 另外一套 studio，连着测试进程里的假供应商。选好的文字模型对整个 studio 都有效，和别的用例共用时，
 * 它们的拆分也会发给假供应商，所以要分开。它和主要的那一套一样，在全部用例之前启动：中途启动容器会
 * 改变本机的网络，浏览器正在打开的页面会因此失败。端口跟着 E2E_PORT 变。
 */
const port = Number(process.env.E2E_PORT || 4199) + 20;
export const TEXT_MODEL_STUDIO = { port, url: `http://127.0.0.1:${port}` };
export const FAKE_PROVIDER_PORT = port + 10;
export const FAKE_PROVIDER_HOST = `127.0.0.1:${FAKE_PROVIDER_PORT}`;
