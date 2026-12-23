const PLAIN_NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u
const MANGLED = /^_?\$[sS]/
const OBJC_METHOD = /^(?:__\d+)?[-+]\[[^\] ]+ ([A-Za-z_]\w*)/
const C_BLOCK = /^__([A-Za-z_]\w*?)_block_invoke/
const COPY_NUMBER_OF_THE_COMPILER = /(?:(?:\.(?:cold|resume|destroy|cleanup|llvm))?\.\d+)+$/
const WRAPPER =
  /^(?:\(\d+\) (?:await|suspend) resume partial function for |partial apply(?: forwarder)? for |async function pointer to |specialized |merged |dynamic |distributed |@objc |@nonobjc |static )/
const PROTOCOL_WITNESS = /^protocol witness for (.*) in conformance .*$/
const HELD_BY_ANOTHER = /^(?:implicit closure|closure|\$defer)(?=[ (])/
const MADE_FOR_ANOTHER =
  /^(?:default argument \d+ of|variable initialization expression of|property wrapper backing initializer of|one-time initialization function for) /
const ACCESSOR = /^(?:getter|setter|modify|read|willset|didset|unsafeAddressor|unsafeMutableAddressor|materializeForSet)$/

function splitAtOutermostIn(name: string): [string, string] | null {
  let depth = 0
  for (let i = 0; i < name.length; i++) {
    const c = name[i]
    if (c === '(' || c === '<') depth++
    else if (c === ')' || (c === '>' && name[i - 1] !== '-')) depth--
    else if (depth === 0 && name.startsWith(' in ', i)) return [name.slice(0, i), name.slice(i + 4)]
  }
  return null
}

function withoutGenerics(name: string): string {
  let depth = 0
  let kept = ''
  for (let i = 0; i < name.length; i++) {
    if (name[i] === '<') depth++
    else if (name[i] === '>' && name[i - 1] !== '-') depth--
    else if (depth === 0) kept += name[i]
  }
  return kept
}

function declarationNamedIn(shown: string): string {
  let name = shown
  for (;;) {
    const before = name
    name = name.replace(WRAPPER, '').replace(PROTOCOL_WITNESS, '$1').replace(MADE_FOR_ANOTHER, '')
    const parts = splitAtOutermostIn(name)
    if (parts) name = HELD_BY_ANOTHER.test(parts[0]) ? parts[1] : parts[0]
    if (name === before) return name
  }
}

/**
 * The bare name of the function a demangled Swift or Objective-C name belongs to, as `#function`
 * gives it: without type, argument labels, generics and accessor, and for a closure or a `defer`
 * the function that holds it. `null` where that is no plain name, as for an operator, and for a
 * name that the upload step cut, which ends with `…`.
 */
export function swiftFunctionName(shown: string): string | null {
  if (MANGLED.test(shown) || shown.endsWith('…')) return null
  const objectiveC = OBJC_METHOD.exec(shown) ?? C_BLOCK.exec(shown)
  if (objectiveC) return objectiveC[1]
  const declaration = declarationNamedIn(shown.replace(COPY_NUMBER_OF_THE_COMPILER, '')).replace(/ #\d+(?= |$)/, '')
  const segments = withoutGenerics(declaration).split('(')[0].trim().split('.')
  if (segments.length > 1 && ACCESSOR.test(segments[segments.length - 1])) segments.pop()
  const bare = segments[segments.length - 1]
    .replace(/^\$/, '')
    .replace(/^__allocating_init$/, 'init')
    .replace(/^__deallocating_deinit$/, 'deinit')
  return PLAIN_NAME.test(bare) ? bare : null
}
