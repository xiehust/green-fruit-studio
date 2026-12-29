import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
// 字体按用到的字分片下载，不会一次全部加载。
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import './styles/tokens.css';
import './styles/base.css';
import { App } from './App.tsx';
import { watchSounds } from './one-sound.ts';
import { RootCrash } from './shell/PageBoundary.tsx';
import { watchActions } from './ui/movement.ts';
import { watchPointer } from './ui/pointer.ts';

const root = document.getElementById('root');
if (!root) throw new Error('页面缺少 #root');
watchActions();
watchPointer();
watchSounds();
// 页面地址仍在 App 里定义。用这种路由，才能在离开有未保存内容的页面前拦住。
const router = createBrowserRouter([{ path: '*', element: <App />, errorElement: <RootCrash /> }]);
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
