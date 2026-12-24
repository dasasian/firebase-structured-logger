/**
 * A small web app built by Vite with `fsl()`, which uploads its maps to the bucket it is given.
 * What the built page saw when it ran is what a browser would send.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { build } from 'vite'
import { fsl } from '../src/vite.js'

export interface BuiltPage {
  /** What the page read from `import.meta.env.VITE_RELEASE_ID`. */
  releaseId: string
  /** The stack of the error the page threw, as the minified bundle gives it. */
  stack: string
  mapsInTheOutput: string[]
}

export const THROWING_LINE = 'src/checkout.ts:2:'

const APP_FILES: Record<string, string> = {
  'package.json': '{ "private": true, "type": "module" }',
  'index.html': '<!doctype html><script type="module" src="/src/main.ts"></script>',
  'src/checkout.ts':
    "export function applyDiscount(total: number): number {\n  if (total > 0) throw new Error('declined')\n  return total\n}\n",
  'src/main.ts': [
    "import { applyDiscount } from './checkout'",
    'let stack = ""',
    'try { applyDiscount(1) } catch (error) { stack = (error as Error).stack ?? "" }',
    'const page = globalThis as unknown as Record<string, unknown>',
    'page.fslSmokePage = { releaseId: import.meta.env.VITE_RELEASE_ID, stack }',
  ].join('\n'),
}

async function runPage(bundle: string): Promise<{ releaseId: string; stack: string }> {
  await import(pathToFileURL(bundle).href)
  return (globalThis as unknown as { fslSmokePage: { releaseId: string; stack: string } }).fslSmokePage
}

/** Builds as a release does, so an upload that fails is thrown, and removes the app afterwards. */
export async function buildAndRunPage(bucket: string, releaseId: string): Promise<BuiltPage> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-built-page-')))
  try {
    for (const [file, content] of Object.entries(APP_FILES)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), content)
    }
    process.env.FSL_UPLOAD_MAPS = 'on'
    process.env.VITE_RELEASE_ID = releaseId
    await build({ root, configFile: false, logLevel: 'warn', plugins: [fsl({ bucket })], build: { modulePreload: { polyfill: false } } })

    const output = path.join(root, 'dist')
    const files = fs.readdirSync(output, { recursive: true, encoding: 'utf-8' })
    const bundle = files.find((file) => file.endsWith('.js'))
    if (!bundle) throw new Error('vite build wrote no bundle')
    return { ...(await runPage(path.join(output, bundle))), mapsInTheOutput: files.filter((file) => file.endsWith('.map')) }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}
