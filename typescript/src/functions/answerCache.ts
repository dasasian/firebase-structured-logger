/**
 * The answers to the last lines of stacks that a source map was read for, web and iOS together,
 * the least recently used going first. A line that no map could answer is never kept.
 */
export const ANSWERS_REMEMBERED = 5000
const LONGEST_KEY_KEPT = 1024

const answers = new Map<string, unknown>()

/**
 * The key of one line: everything its answer depends on. `null` when the parts, some of which a
 * sender chose, are too long to keep.
 */
export function answerKey(...parts: (string | number)[]): string | null {
  if (parts.reduce<number>((length, part) => length + String(part).length, 0) > LONGEST_KEY_KEPT) return null
  return JSON.stringify(parts)
}

export function rememberedAnswer<T>(key: string | null): T | undefined {
  if (key === null) return undefined
  const answer = answers.get(key)
  if (answer === undefined) return undefined
  answers.delete(key)
  answers.set(key, answer)
  return answer as T
}

export function rememberAnswer(key: string | null, answer: unknown): void {
  if (key === null) return
  answers.delete(key)
  answers.set(key, answer)
  if (answers.size > ANSWERS_REMEMBERED) answers.delete(answers.keys().next().value!)
}

export function forgetAnswers(): void {
  answers.clear()
}

export function countRememberedAnswers(): number {
  return answers.size
}
