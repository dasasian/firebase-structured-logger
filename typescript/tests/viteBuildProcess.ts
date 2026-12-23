/**
 * One Vite build with `fsl()`, in a process of its own, so that a build sees only the
 * environment its test gives it. The job is the first argument, as JSON.
 */

import fs from 'fs'
import path from 'path'
import { fsl, type FslViteOptions } from '../src/vite.js'

export interface ViteBuildJob {
  root: string
  /** The installed package: `vite`, or an alias such as `vite-4`. */
  vite: string
  outDir: string
  kind?: 'app'
  options?: FslViteOptions
  build?: Record<string, unknown>
  /** A plugin beside `fsl()`: one that throws once the bundle is made, or one that writes a map of its own after it. */
  beside?: 'throws' | 'writesItsOwnMap'
}

function otherPlugin(job: ViteBuildJob) {
  if (job.beside === 'throws') {
    return {
      name: 'throws',
      writeBundle() {
        throw new Error('a later plugin failed')
      },
    }
  }
  return {
    name: 'service-worker',
    closeBundle() {
      const folder = path.join(job.root, job.outDir)
      fs.writeFileSync(path.join(folder, 'sw.js'), 'self.x = 1\n//# sourceMappingURL=sw.js.map\n//# sourceMappingURL=sw.js.map\n')
      fs.writeFileSync(path.join(folder, 'sw.js.map'), '{}')
    },
  }
}

async function main() {
  const job = JSON.parse(process.argv[2]) as ViteBuildJob
  const vite = (await import(job.vite)) as typeof import('vite')
  const plugins = [fsl(job.options), ...(job.beside ? [otherPlugin(job)] : [])]
  const common = { root: job.root, configFile: false as const, plugins }
  if (job.kind !== 'app') {
    await vite.build({ ...common, build: { outDir: job.outDir, modulePreload: { polyfill: false }, ...job.build } })
    return
  }
  const builder = await vite.createBuilder({
    ...common,
    builder: {},
    build: job.build,
    environments: {
      client: { build: { outDir: `${job.outDir}/client` } },
      ssr: { build: { outDir: `${job.outDir}/server`, rollupOptions: { input: 'src/entryServer.ts' } } },
    },
  })
  await builder.buildApp()
}

main().catch((error: Error) => {
  console.error(error.message)
  process.exit(1)
})
