import { downloadedFiles } from './package.ts';

// GitHub 上在测试之前先下载好，放进缓存，见 ci.yml。
console.log(await downloadedFiles());
