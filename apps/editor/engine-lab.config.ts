import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { lightcraftLicenses } from './lightcraft-licenses.js';
export default defineConfig({
  plugins: [react(), lightcraftLicenses('dist-engine-lab')],
  build: { outDir: 'dist-engine-lab', rollupOptions: { input: { app: 'index.html', engine: 'engine-lab.html' } } },
});
