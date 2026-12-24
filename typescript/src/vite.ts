import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import type { Plugin } from 'vite' with { 'resolution-mode': 'import' }
import { bucketNamedIn, type MapToSave } from './tools/uploadSourceMaps.js'
import { resolveKeyFile } from './tools/keyFile.js'
import { uploadMapsInAThread } from './tools/uploadInThread.js'

export interface FslViteOptions {
  /**
   * Cloud Storage bucket the maps are uploaded to. With none, `VITE_FIREBASE_STORAGE_BUCKET`,
   * else `FIREBASE_STORAGE_BUCKET`, from the environment or Vite's env files.
   */
  bucket?: string
  /**
   * Cloud Storage prefix, `sourcemaps/` with none. The receiving handler must be given the
   * same value, as `sourceMaps: { prefix }`.
   */
  prefix?: string
}

const RELEASE_ID_REFERENCE = 'import.meta.env.VITE_RELEASE_ID'
const SAVE_LIMIT_MS_ENOUGH_FOR_A_LARGE_MAP_ON_A_SLOW_LINE = 60_000
const BUNDLE_MAP_NAME = /\.[cm]?js\.map$/

type BuildOutput =
  | { type: 'chunk'; map: { toString(): string } | null; sourcemapFileName?: string | null }
  | { type: 'asset'; source: string | Uint8Array }

type SourcemapSetting = boolean | 'inline' | 'hidden' | undefined

interface HookContext {
  environment?: { config: { consumer?: string; build: { outDir: string } } }
  error(message: string): never
}

/** Vite's `loadEnv`, loaded when a build starts: Vite is an optional peer that only `/vite` has a use for. */
const loadViteEnvReader = () => import('vite')

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function everythingButTheBuildOutput(cwd: string, outDirs: string[]): string[] {
  const repository = git(cwd, ['rev-parse', '--show-toplevel'])
  const excluded = outDirs
    .map((outDir) => path.relative(repository, path.resolve(fs.realpathSync(cwd), outDir)))
    .filter((inRepository) => inRepository !== '' && !inRepository.startsWith('..') && !path.isAbsolute(inRepository))
    .map((inRepository) => `:(exclude,top)${inRepository.split(path.sep).join('/')}`)
  return [':(top)', ...excluded]
}

function startOfThisBuildProcess(): string {
  return new Date(performance.timeOrigin).toISOString().replace(/[-:]|\.\d+/g, '')
}

function releaseIdFromGit(root: string, outDirs: string[]): string {
  let commit: string
  try {
    commit = git(root, ['rev-parse', '--short', 'HEAD'])
  } catch {
    return `build-${startOfThisBuildProcess()}`
  }
  const changed = git(root, ['status', '--porcelain', '--', ...everythingButTheBuildOutput(root, outDirs)])
  return changed === '' ? commit : `${commit}-${startOfThisBuildProcess()}`
}

function takeMapsOutOfBundle(bundle: Record<string, BuildOutput>): MapToSave[] {
  const maps: MapToSave[] = []
  const take = (bundleFile: string, content: string) => {
    maps.push({ fileName: `${path.posix.basename(bundleFile)}.map`, read: () => content })
  }
  for (const [fileName, output] of Object.entries(bundle)) {
    if (output.type !== 'chunk' || !output.map) continue
    const mapFile = output.sourcemapFileName ?? `${fileName}.map`
    const written = bundle[mapFile]
    take(fileName, written?.type === 'asset' ? String(written.source) : output.map.toString())
    delete bundle[mapFile]
  }
  for (const [fileName, output] of Object.entries(bundle)) {
    const bundleFile = fileName.slice(0, -'.map'.length)
    if (output.type !== 'asset' || !BUNDLE_MAP_NAME.test(fileName) || !bundle[bundleFile]) continue
    take(bundleFile, String(output.source))
    delete bundle[fileName]
  }
  return maps
}

const JAVASCRIPT_NAME = /\.[cm]?js$/
const SOURCE_MAP_COMMENTS_AT_THE_END = /(?:\s*(?:\/\/# sourceMappingURL=\S+|\/\*# sourceMappingURL=\S+ \*\/))+\s*$/

function mapsIn(outDir: string): Map<string, number> {
  if (!fs.existsSync(outDir)) return new Map()
  const names = fs.readdirSync(outDir, { recursive: true, encoding: 'utf-8' }).filter((name) => name.endsWith('.map'))
  return new Map(names.map((name) => [name, fs.statSync(path.join(outDir, name)).mtimeMs]))
}

/**
 * Other plugins, such as one that builds a service worker after the bundle, follow
 * `build.sourcemap` and write a map of their own, with a comment that points to it. Those never
 * pass through a bundle. A map that was in the folder before the build and is unchanged, or
 * that comes from `public/`, is not one of them.
 */
function removeMapsOtherPluginsWrote(outDir: string, publicDir: string, before: Map<string, number>): void {
  for (const [name, writtenAt] of mapsIn(outDir)) {
    if (before.get(name) === writtenAt || (publicDir && fs.existsSync(path.join(publicDir, name)))) continue
    const map = path.join(outDir, name)
    const code = map.slice(0, -'.map'.length)
    if (!JAVASCRIPT_NAME.test(code) || !fs.existsSync(code)) continue
    fs.unlinkSync(map)
    const text = fs.readFileSync(code, 'utf-8')
    fs.writeFileSync(code, text.replace(SOURCE_MAP_COMMENTS_AT_THE_END, '\n'))
  }
}

function isSet(flag: string | undefined): boolean {
  return flag !== undefined && !['', '0', 'false'].includes(flag.toLowerCase())
}

type MapUpload = 'upload' | 'off' | 'notARelease' | 'unknownValue'

function mapUploadOfThisBuild(askedInProcessEnv: string | undefined, ci: string | undefined): MapUpload {
  if (askedInProcessEnv === 'off') return 'off'
  if (askedInProcessEnv === 'on') return 'upload'
  if (askedInProcessEnv) return 'unknownValue'
  return isSet(ci) ? 'upload' : 'notARelease'
}

/**
 * A Vite plugin that gives a production build its release id, which the app reads as
 * `import.meta.env.VITE_RELEASE_ID`, leaves no source map in the output and, for a release,
 * uploads the maps to Cloud Storage under that id. A build is a release with
 * `FSL_UPLOAD_MAPS=on`, or where `CI` is set; `FSL_UPLOAD_MAPS=off` uploads nothing, and any
 * other value stops the build. `FSL_UPLOAD_MAPS` is read from the process environment only,
 * not from Vite's env files. The release id is `VITE_RELEASE_ID` when given, else the short git
 * commit, with the time of the build when changes are not committed. It does nothing in a dev
 * server, a preview, a Vitest run and `build --watch`.
 *
 * A release that cannot upload stops the build.
 */
export function fsl(options: FslViteOptions = {}): Plugin {
  let env: NodeJS.ProcessEnv = {}
  let releaseId = ''
  let appsOwnSourcemap: SourcemapSetting
  let sourcemapOfEnvironment: Record<string, SourcemapSetting> = {}
  let serverBuildWithoutEnvironments = false
  let mapUpload: MapUpload = 'notARelease'
  let saidNothingIsUploaded = false
  let resolved = { root: '', publicDir: '', outDir: '' }
  const mapsBeforeTheBuild = new Map<string, Map<string, number>>()

  const isServerBuild = (context: HookContext) =>
    context.environment ? context.environment.config.consumer === 'server' : serverBuildWithoutEnvironments

  const outDirOf = (context: HookContext) => path.resolve(resolved.root, context.environment?.config.build.outDir ?? resolved.outDir)

  async function upload(context: HookContext, maps: MapToSave[]): Promise<void> {
    const bucket = options.bucket ?? bucketNamedIn(env)
    let problem: { reason: string; remedy: string }
    if (!bucket) {
      problem = {
        reason: 'no bucket is named',
        remedy: "Set VITE_FIREBASE_STORAGE_BUCKET or FIREBASE_STORAGE_BUCKET, or give fsl({ bucket: '<name>' }), and build again.",
      }
    } else {
      try {
        const keyFile = resolveKeyFile(env)
        console.log(`[fsl] Uploading ${maps.length} source map(s) for release ${releaseId}...`)
        const failed = await uploadMapsInAThread(
          { maps: maps.map(({ fileName, read }) => ({ fileName, json: read() })), bucket, releaseId, prefix: options.prefix, keyFile },
          SAVE_LIMIT_MS_ENOUGH_FOR_A_LARGE_MAP_ON_A_SLOW_LINE,
        )
        if (!failed) {
          console.log('[fsl] Source map upload complete.')
          return
        }
        problem = failed
      } catch (error) {
        problem = { reason: String((error as Error).message), remedy: 'Correct this and build again.' }
      }
    }
    context.error(
      [
        `[fsl] Source maps of release ${releaseId} were NOT uploaded: ${problem.reason.replace(/\.$/, '')}.`,
        `[fsl] A release with no maps has stacks nobody can read, so the build stops. ${problem.remedy}`,
        '[fsl] A build that only checks, such as a pull request\'s, sets FSL_UPLOAD_MAPS=off.',
      ].join('\n'),
    )
  }

  function sayOnceThatNothingIsUploaded(): void {
    if (mapUpload === 'upload' || saidNothingIsUploaded) return
    saidNothingIsUploaded = true
    console.log(
      mapUpload === 'off'
        ? `[fsl] FSL_UPLOAD_MAPS=off: the source maps of release ${releaseId} are not uploaded, and are removed from the output.`
        : `[fsl] The source maps of release ${releaseId} are not uploaded, since this build is not a release. A release sets FSL_UPLOAD_MAPS=on in its deploy script.`,
    )
  }

  const plugin = {
    name: 'fsl',
    enforce: 'post' as const,
    apply: (config: { build?: { watch?: unknown } }, { command }: { command: string }) =>
      command === 'build' && !config.build?.watch && !process.env.VITEST,

    async config(
      userConfig: {
        root?: string
        envDir?: string | false
        build?: { ssr?: unknown; outDir?: string; sourcemap?: SourcemapSetting }
        environments?: Record<string, { build?: { outDir?: string; sourcemap?: SourcemapSetting } }>
      },
      { mode }: { mode: string },
    ) {
      const root = path.resolve(userConfig.root ?? process.cwd())
      const { loadEnv } = await loadViteEnvReader()
      const fromEnvFiles = userConfig.envDir === false ? {} : loadEnv(mode, path.resolve(root, userConfig.envDir ?? '.'), '')
      env = { ...fromEnvFiles, ...process.env }
      mapUpload = mapUploadOfThisBuild(process.env.FSL_UPLOAD_MAPS, env.CI)
      if (mapUpload === 'unknownValue') {
        throw new Error(`[fsl] FSL_UPLOAD_MAPS is '${process.env.FSL_UPLOAD_MAPS}'. Set it to on, to upload the source maps, or to off, to upload nothing, or leave it unset.`)
      }
      const outDirs = [userConfig.build?.outDir ?? 'dist', ...Object.values(userConfig.environments ?? {}).flatMap((e) => e.build?.outDir ?? [])]
      releaseId = env.VITE_RELEASE_ID || releaseIdFromGit(root, outDirs.map((outDir) => path.resolve(root, outDir)))
      appsOwnSourcemap = userConfig.build?.sourcemap
      sourcemapOfEnvironment = Object.fromEntries(
        Object.entries(userConfig.environments ?? {}).map(([name, environment]) => [name, environment.build?.sourcemap]),
      )
      serverBuildWithoutEnvironments = Boolean(userConfig.build?.ssr)
      saidNothingIsUploaded = false

      const define = { [RELEASE_ID_REFERENCE]: JSON.stringify(releaseId) }
      if (serverBuildWithoutEnvironments) return { define }
      if (appsOwnSourcemap === true || appsOwnSourcemap === 'inline') {
        console.log(`[fsl] build.sourcemap is ${JSON.stringify(appsOwnSourcemap)}; fsl() builds with 'hidden', so no map is published.`)
      }
      return { define, build: { sourcemap: 'hidden' as const } }
    },

    configEnvironment(name: string, config: { consumer?: string }) {
      const isServer = config.consumer ? config.consumer === 'server' : name !== 'client'
      return { build: { sourcemap: isServer ? (sourcemapOfEnvironment[name] ?? appsOwnSourcemap ?? false) : ('hidden' as const) } }
    },

    configResolved(config: { root: string; publicDir: string; build: { outDir: string } }) {
      resolved = { root: config.root, publicDir: config.publicDir, outDir: config.build.outDir }
    },

    buildStart(this: HookContext) {
      if (isServerBuild(this)) return
      mapsBeforeTheBuild.set(outDirOf(this), mapsIn(outDirOf(this)))
    },

    outputOptions: {
      order: 'post' as const,
      handler(this: HookContext, output: { sourcemap?: unknown }) {
        return isServerBuild(this) ? null : { ...output, sourcemap: 'hidden' as const }
      },
    },

    generateBundle: {
      order: 'post' as const,
      async handler(this: HookContext, _output: unknown, bundle: Record<string, BuildOutput>) {
        if (isServerBuild(this)) return
        const maps = takeMapsOutOfBundle(bundle)
        if (maps.length === 0 || mapUpload !== 'upload') return
        await upload(this, maps)
      },
    },

    closeBundle: {
      order: 'post' as const,
      sequential: true,
      handler(this: HookContext) {
        if (isServerBuild(this)) return
        const outDir = outDirOf(this)
        removeMapsOtherPluginsWrote(outDir, resolved.publicDir, mapsBeforeTheBuild.get(outDir) ?? new Map())
        sayOnceThatNothingIsUploaded()
      },
    },
  }

  return plugin as unknown as Plugin
}
