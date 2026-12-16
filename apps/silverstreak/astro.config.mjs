import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';

export default defineConfig({
  output: 'server',
  devToolbar: {
    enabled:
      process.env.SILVERSTREAK_UI_MOCK !== '1' &&
      process.env.NODE_ENV !== 'test',
  },
  server: { port: Number(process.env.SILVERSTREAK_PORT || 4321) },
  // Let API endpoints answer preflight requests with their own CORS policy.
  vite: { server: { cors: false } },
  adapter: vercel(),
});
