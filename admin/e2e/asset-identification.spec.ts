import { test, expect } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 5000 })

test('auto-discovers candidates and confirms selected verified assets', async ({ page, baseURL }) => {
  let confirmed: unknown
  await page.route('**/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    let response: unknown = {}
    if (path === '/v1/auth/me') response = { username: 'operator', role: 'operator', is_superuser: false, must_change_password: false }
    else if (path === '/v1/assets') response = { assets: [] }
    else if (path === '/v1/endpoints') response = { endpoints: [{ uuid: 'source', name: 'Source one', protocol: 'modbus' }] }
    else if (path === '/v1/assets/identify/preview') {
      response = {
        snapshotId: 'snapshot',
        autoRule: { type: 'tag-pattern', template: '{asset}_{point}' },
        points: [
          { address: 'a', name: 'pump_pressure', protocolAddress: '10', binding: { deviceUuid: 'device', metric: 'pump_pressure' } },
          { address: 'b', name: 'pump_flow', protocolAddress: '11', unresolvedReason: 'Device association unavailable' },
        ],
        suggestions: [{ type: 'tag-pattern', template: '{asset}_{point}', candidateCount: 1, coveragePercent: 100, examples: ['pump'] }],
        candidates: [{
          candidateId: 'candidate', name: 'pump', pointAddresses: ['a', 'b'],
          bindings: [{ address: 'a', deviceUuid: 'device', metric: 'pump_pressure' }],
          classification: { status: 'suggested', assetType: 'Pump', reasons: [] }, conflicts: [],
        }],
        unproposedPointAddresses: [],
      }
    } else if (path === '/v1/assets/identify/confirm') {
      confirmed = request.postDataJSON()
      response = { assets: [] }
    }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'assets')
  await page.getByRole('button', { name: 'Discover Assets' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').first().click()
  await page.getByTitle('Source one (modbus)').last().click()
  await dialog.getByRole('checkbox', { name: /pump — 2 points, 1 verified/ }).check()
  await dialog.getByRole('button', { name: 'Create Selected' }).click()
  await expect.poll(() => confirmed).toMatchObject({
    sourceUuid: 'source', snapshotId: 'snapshot', candidateIds: ['candidate'], classify: true,
    rule: { type: 'tag-pattern', template: '{asset}_{point}' },
  })
})

test('shows filter fallback for large OPC UA source then discovers with filter', async ({ page, baseURL }) => {
  let confirmed: unknown
  await page.route('**/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    let response: unknown = {}
    if (path === '/v1/auth/me') response = { username: 'operator', role: 'operator', is_superuser: false, must_change_password: false }
    else if (path === '/v1/assets') response = { assets: [] }
    else if (path === '/v1/endpoints') response = { endpoints: [{ uuid: 'source', name: 'OPC source', protocol: 'opcua' }] }
    else if (path === '/v1/assets/identify/preview') {
      const body = request.postDataJSON()
      if (!body.pointNameFilter) {
        await route.fulfill({ status: 400, json: { error: 'More than 10,000 points match; enter a more specific point-name filter' } })
        return
      }
      response = {
        snapshotId: 'snapshot',
        autoRule: { type: 'path-pattern', assetSegment: 0 },
        points: [{ address: 'a', name: 'temperature', protocolAddress: 'Motor02/Temperature',
          binding: { deviceUuid: 'source', metric: 'temperature', pointUuid: 'point-1' } }],
        suggestions: [],
        candidates: [{
          candidateId: 'candidate', name: 'Motor02', pointAddresses: ['a'],
          bindings: [{ address: 'a', deviceUuid: 'source', metric: 'temperature', pointUuid: 'point-1' }],
          classification: { status: 'unknown', reasons: [] }, conflicts: [],
        }],
        unproposedPointAddresses: [],
      }
    } else if (path === '/v1/assets/identify/confirm') {
      confirmed = request.postDataJSON()
      response = { assets: [] }
    }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'assets')
  await page.getByRole('button', { name: 'Discover Assets' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').first().click()
  await page.getByTitle('OPC source (opcua)').last().click()
  await expect(dialog.getByPlaceholder('Filter by point name to narrow results')).toBeVisible()
  await dialog.getByPlaceholder('Filter by point name to narrow results').fill('temp')
  await dialog.getByRole('button', { name: 'Load points' }).click()
  await dialog.getByRole('checkbox', { name: /Motor02 — 1 points, 1 verified/ }).check()
  await dialog.getByRole('button', { name: 'Create Selected' }).click()
  await expect.poll(() => confirmed).toMatchObject({ sourceUuid: 'source', pointNameFilter: 'temp', candidateIds: ['candidate'] })
})

test('shows and removes a saved point binding', async ({ page, baseURL }) => {
  let removed = false
  await page.route('**/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    let response: unknown = {}
    if (path === '/v1/auth/me') response = { username: 'operator', role: 'operator', is_superuser: false, must_change_password: false }
    else if (path === '/v1/endpoints') response = { endpoints: [{ uuid: 'source', name: 'OPC source', protocol: 'opcua' }] }
    else if (path === '/v1/assets') response = { assets: [{
      uuid: 'asset', name: 'Motor02', asset_type: null, criticality: 'medium', manufacturer: null, model: null,
      rated_life_hours: null, rated_cycles: null, install_date: null, last_service_date: null, location: null,
      metrics: [], point_bindings: removed ? [] : [{
        id: 7, asset_id: 1, point_uuid: 'point-1', endpoint_uuid: 'source', device_uuid: null, metric: 'temperature',
      }],
    }] }
    else if (path === '/v1/assets/asset/points/7' && request.method() === 'DELETE') {
      removed = true
      response = { deleted: true }
    }
    await route.fulfill({ json: response })
  })

  await page.goto(baseURL + 'assets')
  const row = page.getByRole('row').filter({ hasText: 'Motor02' })
  await expect(row.getByText('1', { exact: true })).toBeVisible()
  await row.getByRole('button', { name: 'Edit' }).click()
  const drawer = page.locator('.ant-drawer-content')
  await expect(drawer.locator('.ant-list-item').filter({ hasText: 'temperature' })).toBeVisible()
  await drawer.locator('.ant-list-item').filter({ hasText: 'temperature' }).getByRole('button').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect.poll(() => removed).toBe(true)
})
