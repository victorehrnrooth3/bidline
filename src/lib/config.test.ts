import { describe, expect, it } from 'vitest'
import {
  adminConfigBodySchema,
  formatCentsAsEurosInput,
  parseEurosToCents,
  venueConfigSchema,
} from './config'
import type { VenueConfig } from './types'

const validConfig: VenueConfig = {
  bidIncrementsCents: [100, 200, 500],
  waiterEnabled: false,
  gracePeriodMinutes: 20,
  creditIntervalMinutes: 10,
  creditAmountCents: 50,
  maxCreditsCents: 300,
  acceptingJoins: true,
  venueMode: 'simple',
  seatPolicy: 'bestFit',
  responseWindowMinutes: 10,
  nextMessageTemplate: "You're next! Make your way over in the next {{minutes}} minutes.",
}

describe('venueConfigSchema (MASTER.md §11)', () => {
  it('accepts the seed default config', () => {
    const result = venueConfigSchema.safeParse(validConfig)
    expect(result.success).toBe(true)
  })

  it('accepts the step-05 acceptance config [250, 1000] and null windows/caps', () => {
    const result = venueConfigSchema.safeParse({
      ...validConfig,
      bidIncrementsCents: [250, 1000],
      maxCreditsCents: null,
      responseWindowMinutes: null,
    })
    expect(result.success).toBe(true)
  })

  it('rejects negative increments', () => {
    const result = venueConfigSchema.safeParse({
      ...validConfig,
      bidIncrementsCents: [-100],
    })
    expect(result.success).toBe(false)
  })

  it('rejects zero and non-integer increments', () => {
    expect(
      venueConfigSchema.safeParse({ ...validConfig, bidIncrementsCents: [0] })
        .success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, bidIncrementsCents: [1.5] })
        .success,
    ).toBe(false)
  })

  it('rejects duplicate increments', () => {
    const result = venueConfigSchema.safeParse({
      ...validConfig,
      bidIncrementsCents: [100, 200, 100],
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toMatch(/duplicates/i)
    }
  })

  it('rejects more than 6 increments and an empty list', () => {
    expect(
      venueConfigSchema.safeParse({
        ...validConfig,
        bidIncrementsCents: [1, 2, 3, 4, 5, 6, 7],
      }).success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, bidIncrementsCents: [] })
        .success,
    ).toBe(false)
  })

  it('rejects a zero credit interval and negative waiter params', () => {
    expect(
      venueConfigSchema.safeParse({
        ...validConfig,
        creditIntervalMinutes: 0,
      }).success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, gracePeriodMinutes: -1 })
        .success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, creditAmountCents: -5 })
        .success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, maxCreditsCents: -5 })
        .success,
    ).toBe(false)
  })

  it('rejects a negative response window but accepts null', () => {
    expect(
      venueConfigSchema.safeParse({
        ...validConfig,
        responseWindowMinutes: -1,
      }).success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({
        ...validConfig,
        responseWindowMinutes: null,
      }).success,
    ).toBe(true)
  })

  it('rejects invalid enums and an empty message template', () => {
    expect(
      venueConfigSchema.safeParse({ ...validConfig, venueMode: 'other' })
        .success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, seatPolicy: 'other' })
        .success,
    ).toBe(false)
    expect(
      venueConfigSchema.safeParse({ ...validConfig, nextMessageTemplate: '  ' })
        .success,
    ).toBe(false)
  })
})

describe('adminConfigBodySchema', () => {
  it('rejects an empty venue name', () => {
    const result = adminConfigBodySchema.safeParse({
      name: '   ',
      config: validConfig,
    })
    expect(result.success).toBe(false)
  })

  it('accepts a name and valid config', () => {
    const result = adminConfigBodySchema.safeParse({
      name: 'Demo Bistro',
      config: validConfig,
    })
    expect(result.success).toBe(true)
  })
})

describe('parseEurosToCents', () => {
  it('parses whole and decimal euro amounts', () => {
    expect(parseEurosToCents('10')).toBe(1000)
    expect(parseEurosToCents('2.50')).toBe(250)
    expect(parseEurosToCents('.5')).toBeNull() // no leading digit
    expect(parseEurosToCents('0.05')).toBe(5)
  })

  it('accepts a comma decimal separator', () => {
    expect(parseEurosToCents('2,50')).toBe(250)
  })

  it('rejects invalid input', () => {
    expect(parseEurosToCents('')).toBeNull()
    expect(parseEurosToCents('abc')).toBeNull()
    expect(parseEurosToCents('-5')).toBeNull()
    expect(parseEurosToCents('1.234')).toBeNull()
    expect(parseEurosToCents('1.2.3')).toBeNull()
  })
})

describe('formatCentsAsEurosInput', () => {
  it('formats cents as a two-decimal euro string', () => {
    expect(formatCentsAsEurosInput(250)).toBe('2.50')
    expect(formatCentsAsEurosInput(1000)).toBe('10.00')
    expect(formatCentsAsEurosInput(5)).toBe('0.05')
  })
})
