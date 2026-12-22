/**
 * A release candidate cannot be published as `latest`. Runs the check as npm does, with
 * the version and tag in the environment, and pins it as the first step of prepublishOnly.
 *
 * Run: npx tsx tests/refuseCandidateAsLatest.ts
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import { assert, reportResults } from './testHelpers.js'

function publishCheck(version: string | undefined, tag: string | undefined) {
  const env = { ...process.env }
  delete env.npm_package_version
  delete env.npm_config_tag
  if (version) env.npm_package_version = version
  if (tag) env.npm_config_tag = tag
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/refuseCandidateAsLatest.ts'], { env, encoding: 'utf8' })
}

const candidateWithNoTag = publishCheck('1.6.0-rc.1', undefined)
assert('a candidate with no tag is refused', candidateWithNoTag.status === 1)
assert('the refusal shows the command to run', candidateWithNoTag.stderr.includes('npm publish --tag next'))
assert('a candidate tagged latest is refused', publishCheck('1.6.0-rc.1', 'latest').status === 1)
assert('a candidate tagged next is published', publishCheck('1.6.0-rc.1', 'next').status === 0)
assert('a release with no tag is published', publishCheck('1.6.0', undefined).status === 0)
assert('an unknown version is refused', publishCheck(undefined, 'next').status === 1)

const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
assert(
  'npm publish runs the check first',
  scripts.prepublishOnly.startsWith('tsx scripts/refuseCandidateAsLatest.ts && '),
)

reportResults()
