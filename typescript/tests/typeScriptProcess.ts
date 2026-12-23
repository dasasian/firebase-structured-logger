/**
 * Starts a TypeScript file as a Node process with tsx's loader, with no `npx` and no tsx
 * command in between: both only start another process, and the suites start many.
 */

import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from 'child_process'
import { pathToFileURL } from 'url'

/** The arguments `node` needs before a `.ts` file. Absolute, so they work from any folder. */
export const TYPESCRIPT_NODE_ARGS = ['--import', pathToFileURL(require.resolve('tsx')).href]

/** Runs `file` with `args` to its end, with its output as text. */
export function runTypeScript(file: string, args: string[], options: SpawnSyncOptions = {}): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [...TYPESCRIPT_NODE_ARGS, file, ...args], { ...options, encoding: 'utf-8' })
}
