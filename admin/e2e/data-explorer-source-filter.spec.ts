import { test, expect } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, channel: process.env.E2E_BROWSER_CHANNEL || undefined })

test('source and protocol options remain available when readings are filtered', async ({ page, baseURL }) => {
  const requests: Array<{ source: string | null; protocol: string | null }> = []
  const sources = [
    { uuid: 'source-1', name: 'Source one', protocol: 'opcua' },
    { uuid: 'source-2', name: 'Source two', protocol: 'opcua' },
    { uuid: 'source-3', name: 'Source three', protocol: 'modbus' },
  ]
  const points = sources.map((source, index) => ({
    id: index + 1, timestamp: new Date().toISOString(), protocol: source.protocol,
    endpointName: source.name, sourceEndpointUuid: source.uuid, metric: `point-${index + 1}`,
    value: 1, quality: 'GOOD', subscriptionId: 1, destinationId: 1, destinationName: 'MQTT', pointCount: 1,
  }))

  await page.route('**/v1/**', async route => {
    const url = new URL(route.request().url())
    let response: unknown = {}
    if (url.pathname === '/v1/auth/me') response = { username: 'operator', role: 'operator', is_superuser: false, must_change_password: false }
    else if (url.pathname === '/v1/endpoints') response = { endpoints: sources }
    else if (url.pathname === '/v1/endpoints/configured-points') response = { points: [], total: 0 }
    else if (url.pathname === '/v1/data-explorer/views') response = { views: [] }
    else if (url.pathname === '/v1/ml-datasets') response = { datasets: [] }
    else if (url.pathname === '/v1/pipeline/points/stats') response = { stats: { total: 3, bad: 0, badAny: 0, stale: 0, recentIn5m: 3, subscriptions: 1, revision: 1 } }
    else if (url.pathname === '/v1/pipeline/points') {
      const source = url.searchParams.get('source')
      const protocol = url.searchParams.get('protocol')
      requests.push({ source, protocol })
      const matches = points.filter(point =>
        (!source || point.sourceEndpointUuid === source) &&
        (!protocol || point.protocol === protocol) &&
        !url.searchParams.get('quality'),
      )
      // Simulate a capped initial page that does not contain every source.
      response = { points: !source && !protocol ? matches.slice(0, 1) : matches, total: matches.length, revision: 1 }
    }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'data-flow')
  await expect(page.getByTestId('point-name')).toHaveText('point-1')
  const sourceFilter = page.getByTestId('data-source-filter')
  const protocolFilter = page.getByTestId('data-protocol-filter')
  const options = page.locator('.ant-select-item-option-content')

  await sourceFilter.locator('.ant-select-selector').click()
  await options.getByText('Source two', { exact: true }).click()
  await expect(page.getByTestId('point-name')).toHaveText('point-2')
  await sourceFilter.locator('.ant-select-selector').click()
  await options.getByText('Source one', { exact: true }).click()
  await expect(page.getByTestId('point-name')).toHaveText('point-1')

  await protocolFilter.locator('.ant-select-selector').click()
  await options.getByText('Modbus', { exact: true }).click()
  await expect(page.getByTestId('point-name')).toHaveCount(0)
  await sourceFilter.locator('.ant-select-selector').click()
  await options.getByText('Source three', { exact: true }).click()
  await expect(page.getByTestId('point-name')).toHaveText('point-3')
  await expect.poll(() => requests.at(-1)).toEqual({ source: 'source-3', protocol: 'modbus' })
  await protocolFilter.locator('.ant-select-selector').click()
  await expect(options.getByText('OPC-UA', { exact: true })).toBeVisible()
})

test('reports source option loading failures and retries on refresh', async ({ page, baseURL }) => {
  let sourceRequests = 0
  await page.route('**/v1/**', async route => {
    const url = new URL(route.request().url())
    let response: unknown = {}
    if (url.pathname === '/v1/auth/me') response = { username: 'operator', role: 'operator', is_superuser: false, must_change_password: false }
    else if (url.pathname === '/v1/endpoints') {
      sourceRequests++
      if (sourceRequests === 1) return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      response = { endpoints: [{ uuid: 'source-2', name: 'Source two', protocol: 'opcua' }] }
    }
    else if (url.pathname === '/v1/data-explorer/views') response = { views: [] }
    else if (url.pathname === '/v1/ml-datasets') response = { datasets: [] }
    else if (url.pathname === '/v1/pipeline/points') response = { points: [], total: 0, revision: 1 }
    else if (url.pathname === '/v1/pipeline/points/stats') response = { stats: { total: 0, bad: 0, badAny: 0, stale: 0, recentIn5m: 0, subscriptions: 0, revision: 1 } }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'data-flow')
  const warning = page.getByText('Unable to load all source filter options. Use Refresh to retry.')
  await expect(warning).toBeVisible()
  await page.getByTestId('data-refresh').click()
  await expect(warning).not.toBeVisible()
  await page.getByTestId('data-source-filter').locator('.ant-select-selector').click()
  await expect(page.locator('.ant-select-item-option-content').getByText('Source two', { exact: true })).toBeVisible()
})
