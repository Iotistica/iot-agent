import { test, expect } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, channel: process.env.E2E_BROWSER_CHANNEL || undefined })

test('filters source and data quality and displays the cause', async ({ page, baseURL }) => {
  const requests: string[] = []
  const readings = [
    { metric: 'source_bad', quality: 'BAD', dqStatus: 'good' },
    { metric: 'data_bad', quality: 'GOOD', dqStatus: 'bad' },
    { metric: 'both_bad', quality: 'BAD', dqStatus: 'BAD' },
    { metric: 'degraded', quality: 'GOOD', dqStatus: 'degraded' },
    { metric: 'unknown', quality: 'GOOD' },
  ].map((point, index) => ({
    ...point, id: index + 1, timestamp: new Date().toISOString(), protocol: 'opcua',
    endpointName: 'Source', sourceEndpointUuid: 'source', value: 10, subscriptionId: 1,
    destinationId: 1, destinationName: 'MQTT', pointCount: 1,
  }))

  await page.route('**/v1/**', async route => {
    const url = new URL(route.request().url())
    let response: unknown = {}
    if (url.pathname === '/v1/auth/me') response = { username: 'admin', role: 'admin', is_superuser: true, must_change_password: false }
    else if (url.pathname === '/v1/endpoints') response = { endpoints: [] }
    else if (url.pathname === '/v1/data-explorer/views') response = { views: [] }
    else if (url.pathname === '/v1/ml-datasets') response = { datasets: [] }
    else if (url.pathname === '/v1/pipeline/points/stats') response = { stats: { total: 5, bad: 2, badAny: 3, stale: 0, recentIn5m: 5, subscriptions: 1, revision: 1 } }
    else if (url.pathname === '/v1/pipeline/points') {
      const quality = url.searchParams.get('quality') || ''
      requests.push(quality)
      const points = readings.filter(point => {
        const sourceBad = point.quality === 'BAD'
        const dataBad = point.dqStatus?.toLowerCase() === 'bad'
        if (quality === 'BAD_ANY') return sourceBad || dataBad
        if (quality === 'BAD_SOURCE') return sourceBad
        if (quality === 'BAD_DATA') return dataBad
        if (quality === 'DEGRADED_DATA') return point.dqStatus?.toLowerCase() === 'degraded'
        if (quality === 'GOOD') return !sourceBad && !dataBad
        return true
      })
      response = { points, total: points.length, revision: 1 }
    }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'data-flow')
  const rows = page.locator('.ant-table-row')
  await expect(page.getByTestId('point-name')).toHaveCount(5)
  await expect(page.locator('.metric-card', { hasText: 'Bad quality points' })).toContainText('3')
  await expect(rows.filter({ hasText: 'both_bad' })).toContainText('Source BAD')
  await expect(rows.filter({ hasText: 'both_bad' })).toContainText('Data BAD')
  await expect(rows.filter({ hasText: 'degraded' })).toContainText('Data DEGRADED')
  await rows.filter({ hasText: 'source_bad' }).getByRole('button', { name: 'Pin point' }).click()

  async function filter(label: string, value: string, expected: string[]) {
    await page.getByTestId('data-quality-filter').locator('.ant-select-selector').click()
    await page.locator('.ant-select-item-option-content').getByText(label, { exact: true }).click()
    await expect.poll(() => requests.at(-1)).toBe(value)
    await expect(page.getByTestId('point-name')).toHaveCount(expected.length)
    for (const name of expected) await expect(page.getByTestId('point-name').getByText(name, { exact: true })).toBeVisible()
  }

  await filter('Any bad quality', 'BAD_ANY', ['source_bad', 'data_bad', 'both_bad'])
  await filter('Bad source quality', 'BAD_SOURCE', ['source_bad', 'both_bad'])
  await filter('Bad data quality', 'BAD_DATA', ['data_bad', 'both_bad'])
  await expect(page.getByTestId('point-name').getByText('source_bad', { exact: true })).toHaveCount(0)
  await rows.filter({ hasText: 'data_bad' }).click()
  const drawer = page.locator('.ant-drawer-content')
  await expect(drawer.getByText('Source quality')).toBeVisible()
  await expect(drawer.getByText('Data quality', { exact: true })).toBeVisible()
  await drawer.getByRole('button', { name: 'Close' }).click()
  await filter('Degraded data quality', 'DEGRADED_DATA', ['degraded'])
  await filter('Good / current', 'GOOD', ['degraded', 'unknown'])
})

test('refreshes the selected quality filter after an in-flight request', async ({ page, baseURL }) => {
  let releaseFirst: (() => void) | undefined
  const requests: string[] = []
  await page.route('**/v1/**', async route => {
    const url = new URL(route.request().url())
    let response: unknown = {}
    if (url.pathname === '/v1/auth/me') response = { username: 'admin', role: 'admin', is_superuser: true, must_change_password: false }
    else if (url.pathname === '/v1/endpoints') response = { endpoints: [] }
    else if (url.pathname === '/v1/data-explorer/views') response = { views: [] }
    else if (url.pathname === '/v1/ml-datasets') response = { datasets: [] }
    else if (url.pathname === '/v1/pipeline/points/stats') response = { stats: { total: 1, bad: 0, badAny: 0, stale: 0, recentIn5m: 1, subscriptions: 1, revision: 1 } }
    else if (url.pathname === '/v1/pipeline/points') {
      const quality = url.searchParams.get('quality') || ''
      requests.push(quality)
      if (requests.length === 1) await new Promise<void>(resolve => { releaseFirst = resolve })
      const points = quality === 'DEGRADED_DATA' ? [{
        id: 1, timestamp: new Date().toISOString(), protocol: 'opcua', endpointName: 'Source',
        metric: 'degraded_point', quality: 'GOOD', dqStatus: 'degraded', value: 10, subscriptionId: 1,
        destinationId: 1, destinationName: 'MQTT', pointCount: 1,
      }] : []
      response = { points, total: points.length, revision: 1 }
    }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'data-flow')
  await expect.poll(() => !!releaseFirst).toBe(true)
  await page.getByTestId('data-quality-filter').locator('.ant-select-selector').click()
  await page.locator('.ant-select-item-option-content').getByText('Degraded data quality', { exact: true }).click()
  releaseFirst?.()
  await expect.poll(() => requests).toEqual(['', 'DEGRADED_DATA'])
  await expect(page.getByTestId('point-name')).toHaveText('degraded_point')
})
