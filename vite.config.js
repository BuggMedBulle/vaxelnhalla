import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Relativ base gör att bygget fungerar på GitHub Pages oavsett reponamn.
export default defineConfig({
  plugins: [react()],
  base: './',
})
