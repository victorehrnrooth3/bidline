import { describe, expect, it } from 'vitest'
import {
  DEFAULT_NEXT_MESSAGE_TEMPLATE,
  TIMING_FREE_NEXT_MESSAGE,
  maskEmail,
  maskPhone,
  renderNextMessage,
} from './notifications'

describe('renderNextMessage (MASTER.md §7, step 06)', () => {
  it('substitutes {{minutes}} with the window in the default template', () => {
    expect(renderNextMessage(DEFAULT_NEXT_MESSAGE_TEMPLATE, 10)).toBe(
      "You're next! Make your way over in the next 10 minutes to keep your place.",
    )
  })

  it('renders the timing-free default when the window is null and the template is the default', () => {
    expect(renderNextMessage(DEFAULT_NEXT_MESSAGE_TEMPLATE, null)).toBe(
      TIMING_FREE_NEXT_MESSAGE,
    )
    expect(renderNextMessage(DEFAULT_NEXT_MESSAGE_TEMPLATE, null)).toBe(
      "You're next! Please make your way over to keep your place.",
    )
  })

  it('renders a custom template with the window value (acceptance: "Table ready, {{minutes}} min!")', () => {
    expect(renderNextMessage('Table ready, {{minutes}} min!', 10)).toBe(
      'Table ready, 10 min!',
    )
  })

  it('renders {{minutes}} empty in a custom template when the window is null', () => {
    expect(renderNextMessage('Table ready, {{minutes}} min!', null)).toBe(
      'Table ready,  min!',
    )
  })

  it('leaves a custom template without {{minutes}} unchanged (window set or null)', () => {
    expect(renderNextMessage('Table ready!', 10)).toBe('Table ready!')
    expect(renderNextMessage('Table ready!', null)).toBe('Table ready!')
  })

  it('substitutes every occurrence of the placeholder', () => {
    expect(
      renderNextMessage('{{minutes}} min — again {{minutes}} min', 5),
    ).toBe('5 min — again 5 min')
  })

  it('treats a whitespace-padded default template as the default', () => {
    expect(
      renderNextMessage(`  ${DEFAULT_NEXT_MESSAGE_TEMPLATE}  `, null),
    ).toBe(TIMING_FREE_NEXT_MESSAGE)
  })
})

describe('maskEmail (MASTER.md §8)', () => {
  it('keeps the first local-part character and the domain', () => {
    expect(maskEmail('john@example.com')).toBe('j•••@example.com')
  })

  it('matches the MASTER.md example shape j•••@domain.tld', () => {
    expect(maskEmail('jane@domain.tld')).toBe('j•••@domain.tld')
  })

  it('handles single-character local parts', () => {
    expect(maskEmail('j@example.com')).toBe('j•••@example.com')
  })

  it('trims surrounding whitespace', () => {
    expect(maskEmail('  anna@example.com  ')).toBe('a•••@example.com')
  })

  it('degrades to a fixed mask without a usable local part or domain', () => {
    expect(maskEmail('@example.com')).toBe('•••')
    expect(maskEmail('john@')).toBe('•••')
    expect(maskEmail('not-an-email')).toBe('•••')
    expect(maskEmail('')).toBe('•••')
  })

  it('does not leak the local-part length', () => {
    expect(maskEmail('al@example.com').length).toBe(
      maskEmail('alexander@example.com').length,
    )
  })
})

describe('maskPhone (MASTER.md §8)', () => {
  it('matches the MASTER.md example shape +•• ••• •• 45', () => {
    expect(maskPhone('+32 470 12 34 45')).toBe('+•• ••• •• 45')
  })

  it('keeps only the last two digits visible', () => {
    expect(maskPhone('+1 555 123 4567')).toBe('+•• ••• •• 67')
    expect(maskPhone('0470123456')).toBe('•• ••• •• 56')
  })

  it('preserves a leading + and omits it when absent', () => {
    expect(maskPhone('+32470123456').startsWith('+')).toBe(true)
    expect(maskPhone('32470123456').startsWith('+')).toBe(false)
  })

  it('degrades to a fixed mask when there are no digits', () => {
    expect(maskPhone('')).toBe('•••')
    expect(maskPhone('abc')).toBe('•••')
  })

  it('pads a single digit without leaking length', () => {
    expect(maskPhone('5')).toBe('•• ••• •• •5')
  })

  it('does not leak the number length', () => {
    expect(maskPhone('+32 470 12 34 56').length).toBe(maskPhone('+1 555 123 4567').length)
  })
})
