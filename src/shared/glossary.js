/**
 * Custom glossary & post-ASR correction utilities.
 *
 * Users may supply one rule per line:
 *   - Replacement rule: `wrong=right` or `wrong -> right` or `wrong => right`
 *     Multiple wrong variants can be separated by `|` or `/`, e.g. `foo|bar=baz`.
 *   - Comment lines starting with `#` or `//` and blank lines are ignored.
 *
 * Kept completely generic and user-editable so the plugin ships with zero
 * private or organization-specific vocabulary.
 */

/**
 * Parse a multiline glossary string into normalized replacement rules.
 * Longer source phrases are sorted first so specific terms win over substrings.
 * @param {string} raw
 * @returns {Array<{ from: string, to: string }>}
 */
export function parseGlossaryRules(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  const rules = []
  const seen = new Set()
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    let left = ''
    let right = ''
    const arrowIdx = line.indexOf('=>') !== -1
      ? line.indexOf('=>')
      : line.indexOf('->') !== -1
        ? line.indexOf('->')
        : line.indexOf('→') !== -1
          ? line.indexOf('→')
          : line.indexOf('=')
    if (arrowIdx === -1) continue
    const sepLen = line.slice(arrowIdx, arrowIdx + 2) === '=>' || line.slice(arrowIdx, arrowIdx + 2) === '->' ? 2 : 1
    left = line.slice(0, arrowIdx).trim()
    right = line.slice(arrowIdx + sepLen).trim()
    if (!left || !right) continue
    for (const variant of left.split(/[|/｜]/)) {
      const from = variant.trim()
      if (!from || from === right) continue
      const key = `${from}\u0000${right}`
      if (seen.has(key)) continue
      seen.add(key)
      rules.push({ from, to: right })
    }
  }
  rules.sort((a, b) => b.from.length - a.from.length)
  return rules
}

/**
 * Apply parsed replacement rules to an ASR transcript snippet.
 * @param {string} text
 * @param {Array<{ from: string, to: string }>} rules
 * @returns {string}
 */
export function applyGlossary(text, rules) {
  if (typeof text !== 'string' || text === '' || !Array.isArray(rules) || rules.length === 0) {
    return text
  }
  let output = text
  for (const rule of rules) {
    if (!rule.from) continue
    // ASCII words match case-insensitively; CJK/mixed terms use direct literal replace
    if (/^[a-zA-Z0-9 _.-]+$/.test(rule.from)) {
      const escaped = rule.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      output = output.replace(new RegExp(escaped, 'gi'), rule.to)
    } else {
      output = output.split(rule.from).join(rule.to)
    }
  }
  return output
}
