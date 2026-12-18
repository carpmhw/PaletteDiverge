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

export default defineConfig({ base: './', plugins: [styleLibrary()] });
