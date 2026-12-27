// Builds what the iOS app bundles (out/ios): `--mode web` the UI, `--mode core` the native core's script.
import { mkdirSync, writeFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import pkg from './package.json'

export default defineConfig(({ mode }) => {
  if (mode === 'web') {
    return {
      root: 'src/renderer',
      base: './',
      plugins: [react()],
      build: { outDir: '../../out/ios/web', emptyOutDir: true, target: 'safari26' }
    }
  }
  // The app version comes from package.json, like on the desktop
  mkdirSync('out/ios', { recursive: true })
  writeFileSync('out/ios/Version.xcconfig', `MARKETING_VERSION = ${pkg.version}\n`)
  return {
    publicDir: false,
    build: {
      outDir: 'out/ios/core',
      emptyOutDir: true,
      target: 'safari26',
      minify: false, // readable stack traces in the device log
      lib: { entry: 'src/ios/core.ts', formats: ['iife'], name: 'PainCaveBundle', fileName: () => 'core.js' }
    }
  }
})
