import { describe, expect, it } from 'vitest'
import {
  computeDisplayName,
  FIRST_NAME_MAX_LENGTH,
  validateFirstName,
} from './names'

describe('validateFirstName', () => {
  it('accepts a normal name and returns it trimmed', () => {
    expect(validateFirstName('  Anna  ')).toEqual({ ok: true, name: 'Anna' })
  })

  it('rejects an empty string', () => {
    const result = validateFirstName('')
    expect(result.ok).toBe(false)
  })

  it('rejects whitespace-only input', () => {
    const result = validateFirstName('   ')
    expect(result.ok).toBe(false)
  })

  it('rejects names longer than 30 characters', () => {
    const result = validateFirstName('A'.repeat(FIRST_NAME_MAX_LENGTH + 1))
    expect(result.ok).toBe(false)
  })

  it('accepts a name of exactly 30 characters', () => {
    const result = validateFirstName('A'.repeat(FIRST_NAME_MAX_LENGTH))
    expect(result).toEqual({
      ok: true,
      name: 'A'.repeat(FIRST_NAME_MAX_LENGTH),
    })
  })

  it('counts characters after trimming', () => {
    // 30 chars + surrounding spaces is still valid.
    const result = validateFirstName(`  ${'A'.repeat(30)}  `)
    expect(result.ok).toBe(true)
  })
})

describe('computeDisplayName', () => {
  it('returns the plain name when no one waiting has it', () => {
    expect(computeDisplayName('Anna', [])).toBe('Anna')
    expect(computeDisplayName('Anna', ['Marco', 'Sofia'])).toBe('Anna')
  })

  it('adds (2) when one waiting entry has the same name', () => {
    expect(computeDisplayName('Anna', ['Anna'])).toBe('Anna (2)')
  })

  it('adds (3) when two waiting entries have the same name', () => {
    expect(computeDisplayName('Anna', ['Anna', 'Anna'])).toBe('Anna (3)')
  })

  it('matches case-insensitively ("anna" collides with "Anna")', () => {
    expect(computeDisplayName('anna', ['Anna'])).toBe('anna (2)')
    expect(computeDisplayName('ANNA', ['anna', 'Anna'])).toBe('ANNA (3)')
    expect(computeDisplayName('Anna', ['anna'])).toBe('Anna (2)')
  })

  it('preserves the entered casing in the display name', () => {
    expect(computeDisplayName('anna', ['ANNA'])).toBe('anna (2)')
  })

  it('ignores different names entirely', () => {
    expect(computeDisplayName('Anna', ['Annabelle', 'Ann'])).toBe('Anna')
  })

  it('counts first names, not display names (numbering is stable)', () => {
    // Two waiting Annas exist (displayed "Anna" and "Anna (2)"); a third
    // join sees two matching first names → "Anna (3)", regardless of what
    // the waiting entries are displayed as.
    expect(computeDisplayName('Anna', ['Anna', 'Anna'])).toBe('Anna (3)')
  })
})
