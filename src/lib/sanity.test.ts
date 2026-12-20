import { describe, expect, it } from 'vitest'

// Trivial passing test to validate the vitest setup (step 01, deliverable 10).
// Real tests for ranking / seating / credits / notifications arrive with
// the steps that touch that logic (MASTER.md §14.4).
describe('sanity', () => {
  it('runs the test runner', () => {
    expect(1 + 1).toBe(2)
  })
})
