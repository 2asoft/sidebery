import { describe, expect, test } from 'vitest'
import * as Containers from 'src/services/containers'
import * as Utils from 'src/utils'
import { DEFAULT_CONTAINER } from 'src/defaults'

describe('Containers.getCPID and Containers.parseCPID', () => {
  test('norm container', () => {
    const container = Utils.clone(DEFAULT_CONTAINER)
    container.color = 'blue'
    container.icon = 'fingerprint'
    container.name = '123'
    const cpid = Containers.getCPID(container)
    const info = Containers.parseCPID(cpid)
    expect(info?.color).toBe('blue')
    expect(info?.icon).toBe('fingerprint')
    expect(info?.name).toBe('123')
  })
})

describe('Containers.parseReopenRule', () => {
  test.each(['g', 'y', 'gy'])('matches the same URL repeatedly with the %s flag', flags => {
    // Arrange
    const rule = Containers.parseReopenRule(`/example\\.com/${flags}`)
    const url = 'example.com/page'
    if (!(rule instanceof RegExp)) throw new Error('expected a RegExp rule')

    // Act
    const results = [rule.test(url), rule.test(url), rule.test(url)]

    // Assert
    expect(results).toEqual([true, true, true])
  })

  test('keeps the case-insensitive flag', () => {
    // Arrange
    const raw = '/EXAMPLE\\.com/gi'

    // Act
    const rule = Containers.parseReopenRule(raw)

    // Assert
    expect(rule).toEqual(/EXAMPLE\.com/i)
  })
})
