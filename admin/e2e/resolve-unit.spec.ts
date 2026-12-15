import { test, expect, type Page } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, channel: process.env.E2E_BROWSER_CHANNEL || undefined })

async function mockApi(page: Page, failResolve = false) {
  const saved: Array<Record<string, unknown>> = []
  let healthRequests = 0
  await page.route('**/v1/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    let response: unknown = {}
    if (url.pathname === '/v1/auth/me') response = { username: 'operator', role: 'operator', is_superuser: false, must_change_password: false }
    else if (url.pathname === '/v1/endpoints') response = { endpoints: [] }
    else if (url.pathname === '/v1/data-explorer/views') response = { views: [] }
    else if (url.pathname === '/v1/ml-datasets') response = { datasets: [] }
    else if (url.pathname === '/v1/anomaly-alerts') response = { alerts: [], total: 0 }
    else if (url.pathname === '/v1/anomaly-incidents/stats') response = { open: 0, active: 0, resolved: 0, total: 0 }
    else if (url.pathname === '/v1/pipeline/points/stats') response = { stats: { total: 3, bad: 1, badAny: 1, stale: 0, recentIn5m: 3, subscriptions: 1, revision: 1 } }
    else if (url.pathname === '/v1/pipeline/points') response = {
      total: 3, revision: 1, points: [
        { metric: 'speed', unit: 'RPM', dqIssueCodes: ['UNIT_UNRESOLVED'], dqStatus: 'degraded', quality: 'GOOD' },
        { metric: 'missing_unit', dqIssueCodes: ['UNIT_UNRESOLVED'], dqStatus: 'degraded', quality: 'GOOD' },
        { metric: 'source_fault', dqIssueCodes: ['SOURCE_BAD'], dqStatus: 'bad', quality: 'BAD' },
      ].map((point, index) => ({
        ...point, id: index + 1, timestamp: new Date().toISOString(), protocol: 'opcua', endpointName: 'Source',
        value: 10, subscriptionId: 1, destinationId: 1, destinationName: 'MQTT', pointCount: 1,
      })),
    }
    else if (url.pathname === '/v1/dashboard/stats') response = {
      cpu_usage: 1, memory_percent: 1, memory_used: 1, memory_total: 100, storage_percent: 1,
      storage_used: 1, storage_total: 100, uptime: 1, hostname: 'agent', network: [],
    }
    else if (url.pathname === '/v1/normalization-health') {
      healthRequests++
      response = {
        unknownUnits: { count: 1, items: [{ label: 'mm/s', protocol: 'opcua', count: 1, firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString() }] },
        conversionFailures: { count: 0, items: [] },
      }
    }
    else if (url.pathname === '/v1/units/canonical') response = [{ canonical_unit: 'radianPerSecond', symbol: 'rad/s', quantity: 'angular velocity', description: null }]
    else if (url.pathname === '/v1/units/suggest') response = [{ canonical_unit: 'radianPerSecond', symbol: 'rad/s', quantity: 'angular velocity', score: 90, matchedVia: 'alias' }]
    else if (url.pathname === '/v1/normalization-health/resolve-unit') {
      saved.push(request.postDataJSON())
      if (failResolve) return route.fulfill({ status: 409, json: { error: 'Unit mapping already exists' } })
      response = {}
    }
    await route.fulfill({ json: response })
  })
  return { saved, healthRequests: () => healthRequests }
}

test('resolves an unresolved point unit and disables unrelated issues', async ({ page, baseURL }) => {
  const { saved } = await mockApi(page)
  await page.goto(baseURL + 'data-flow')
  const rows = page.locator('.ant-table-row')
  await rows.filter({ hasText: 'speed' }).click()
  let drawer = page.locator('.ant-drawer-content')
  await drawer.getByRole('button', { name: 'Resolve' }).click()
  const modal = page.getByRole('dialog', { name: 'Resolve unit' })
  await expect(modal.getByText('RPM', { exact: true })).toBeVisible()
  await expect(modal.getByText('opcua', { exact: true })).toBeVisible()
  await modal.getByText('radianPerSecond', { exact: true }).click()
  await modal.getByRole('button', { name: 'Save mapping' }).click()
  await expect.poll(() => saved).toContainEqual({ rawUnit: 'RPM', sourceSystem: 'opcua', canonicalUnit: 'radianPerSecond' })
  await expect(modal).not.toBeVisible()
  await expect(drawer.getByText('UNIT_UNRESOLVED')).toBeVisible()
  await drawer.getByRole('button', { name: 'Close' }).click()

  await rows.filter({ hasText: 'missing_unit' }).click()
  drawer = page.locator('.ant-drawer-content')
  await expect(drawer.getByRole('button', { name: 'Resolve' })).toBeDisabled()
  await drawer.getByRole('button', { name: 'Close' }).click()
  await rows.filter({ hasText: 'source_fault' }).click()
  await expect(drawer.getByRole('button', { name: 'Resolve' })).toBeDisabled()
})

test('dashboard uses the same resolver and refreshes normalization health', async ({ page, baseURL }) => {
  const { saved, healthRequests } = await mockApi(page)
  await page.goto(baseURL)
  await page.locator('.section-label').filter({ hasText: 'Normalization Health' }).getByText('View details →').click()
  const drawer = page.locator('.ant-drawer-content')
  await drawer.getByRole('row').filter({ hasText: 'mm/s' }).getByRole('button', { name: 'Resolve' }).click()
  const modal = page.getByRole('dialog', { name: 'Resolve unit' })
  await expect(modal.getByText('mm/s', { exact: true })).toBeVisible()
  await modal.getByText('radianPerSecond', { exact: true }).click()
  const before = healthRequests()
  await modal.getByRole('button', { name: 'Save mapping' }).click()
  await expect.poll(() => saved).toContainEqual({ rawUnit: 'mm/s', sourceSystem: 'opcua', canonicalUnit: 'radianPerSecond' })
  await expect.poll(healthRequests).toBeGreaterThan(before)
})

test('shows mapping errors without closing the resolver', async ({ page, baseURL }) => {
  await mockApi(page, true)
  await page.goto(baseURL + 'data-flow')
  await page.locator('.ant-table-row').filter({ hasText: 'speed' }).click()
  await page.locator('.ant-drawer-content').getByRole('button', { name: 'Resolve' }).click()
  const modal = page.getByRole('dialog', { name: 'Resolve unit' })
  await modal.getByText('radianPerSecond', { exact: true }).click()
  await modal.getByRole('button', { name: 'Save mapping' }).click()
  await expect(page.getByText('Unit mapping already exists')).toBeVisible()
  await expect(modal).toBeVisible()
})
