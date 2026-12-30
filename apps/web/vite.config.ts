import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const FONTS = ['inter', 'noto-sans-sc'];

/** studio 自己的许可证，“关于”里要能打开；字体随界面一起发出去，它们的许可要求附上原文。 */
function licenses(): Plugin {
  return {
    name: 'licenses',
    apply: 'build',
    async generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/studio.txt',
        source: await readFile(new URL('../../LICENSE', import.meta.url)),
      });
      for (const font of FONTS) {
        const file = new URL(import.meta.resolve(`@fontsource-variable/${font}/LICENSE`));
        this.emitFile({
          type: 'asset',
          fileName: `licenses/${font}-OFL.txt`,
          source: await readFile(file),
        });
      }
    },
  };
}

/** 构建时就压缩好，接口服务直接发，不用每次现压。图片和字体本来就压过。 */
function precompress(): Plugin {
  let outDir = '';
  return {
    name: 'precompress',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files = await readdir(outDir, { recursive: true });
      const texts = files.filter((file) => /\.(js|css|html|svg|txt|md)$/.test(file));
      await Promise.all(
        texts.map(async (file) => {
          const content = await readFile(join(outDir, file));
          const quality = { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } };
          await writeFile(
            join(outDir, `${file}.br`),
            await promisify(brotliCompress)(content, quality),
          );
          await writeFile(join(outDir, `${file}.gz`), await promisify(gzip)(content));
        }),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), licenses(), precompress()],
  build: {
    // 小文件也不写进样式里：内容安全策略不允许 data: 形式的字体，最小的几个字体分片会加载不出来。
    assetsInlineLimit: 0,
    license: { fileName: 'licenses/scripts.txt' },
    // 第三方库很少变，单独成一个文件，改了界面之后浏览器里缓存的它仍然能用。
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: 'vendor', test: /node_modules/ }] } },
    },
    // 它压缩前五百多 KB，已经没有能拆的了，不用每次构建都提醒。
    chunkSizeWarningLimit: 700,
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WEB_PORT || 5173),
    strictPort: true,
    // 保留浏览器里的地址：接口服务拿它和请求的来源比对。
    proxy: {
      '/api': { target: `http://127.0.0.1:${process.env.PORT || 4100}`, changeOrigin: false },
    },
  },
});
