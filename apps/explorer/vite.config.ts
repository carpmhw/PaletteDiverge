import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { buildStyleLibrary } from '../../scripts/style-library.ts';

const libraryFile = 'style-library.json';

// 風格庫在建置期由 catalog 產生並與頁面同源輸出，執行時不向外站補檔；開發伺服器即時產生同一份內容。
function styleLibrary(): Plugin {
  return {
    name: 'palette-style-library',
    configureServer(server) {
      server.middlewares.use(`/${libraryFile}`, (_request, response, next) => {
        buildStyleLibrary().then((library) => {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(library));
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: libraryFile, source: `${JSON.stringify(await buildStyleLibrary())}\n` });
    },
  };
}

// 第三方套件拆成獨立 chunk：下載總量不變，但依賴未升級時新版部署可沿用快取，主程式也不再超過 500 kB 警告門檻。
// React 與其排程器另成一組，因為它們最少變動；其餘依賴（zod、culori 等）合為一組。
export default defineConfig({
  base: './',
  plugins: [styleLibrary()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:react|react-dom|scheduler)[\\/]/, priority: 2 },
            { name: 'vendor', test: /[\\/]node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
});
