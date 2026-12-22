/**
 * Stops `npm publish` when the version is a release candidate and the tag is `latest`,
 * which is the tag npm uses when none is given. npm sets both variables for its scripts.
 */
const version = process.env.npm_package_version
const tag = process.env.npm_config_tag || 'latest'

if (!version) {
  console.error('npm_package_version is not set. Run this through npm: npm publish.')
  process.exit(1)
}

const isCandidate = version.includes('-')

if (isCandidate && tag === 'latest') {
  console.error(`${version} is a release candidate, and this publish would make it the latest version for every app.`)
  console.error('Run: npm publish --tag next')
  process.exit(1)
}
