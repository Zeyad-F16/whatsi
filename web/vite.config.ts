import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// Vite بيعرض رسالة إنجليزي على /v2 من غير الشرطة الأخيرة، فبنحوّله زي ما السيرفر الأساسي بيعمل.
const trailingSlash: Plugin = {
  name: 'trailing-slash',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const [path, query] = (req.url ?? '').split('?');
      if (path !== '/v2') return next();
      res.writeHead(302, { Location: `/v2/${query ? `?${query}` : ''}` }).end();
    });
  },
};

export default defineConfig({
  base: '/v2/',
  plugins: [trailingSlash, react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3050' },
  },
});
