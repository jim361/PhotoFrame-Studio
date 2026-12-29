import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { lightcraftLicenses } from './lightcraft-licenses.js';

export default defineConfig({
  plugins: [react(), lightcraftLicenses('dist')],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
