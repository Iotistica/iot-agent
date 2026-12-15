import { test, expect } from '@playwright/test'

test.describe('Settings — License tab', () => {
  test('shows license status card', async ({ page, baseURL }) => {
    await page.goto(baseURL + 'settings')

    // Click the License tab
    await page.locator('.ant-tabs-tab', { hasText: 'License' }).click()

    // License Status card should be visible
    await expect(page.getByText('License Status')).toBeVisible({ timeout: 5_000 })

    // Should show a state badge (unlicensed, trial, or paid)
    const stateBadge = page.locator('.ant-badge-status-text, .ant-tag')
    await expect(stateBadge.first()).toBeVisible()
  })

  test('allows a viewer to reset only an expired trial', async ({ page, baseURL }) => {
    let status: Record<string, unknown> = { state: 'unlicensed' }
    await page.route('**/v1/auth/me', route => route.fulfill({
      json: { username: 'viewer', role: 'viewer', is_superuser: false, must_change_password: false },
    }))
    await page.route('**/v1/license', route => route.fulfill({ json: status }))
    await page.route('**/v1/license/trial/reset', route => route.fulfill({
      json: { state: 'trial', tier: 'trial', daysRemaining: 7 },
    }))
    await page.goto(baseURL + 'settings?tab=license')

    const statusCard = page.locator('.ant-card').filter({ has: page.getByText('License Status', { exact: true }) })
    const reset = statusCard.getByRole('button', { name: 'Reset trial' })
    await expect(statusCard.getByText('Unlicensed', { exact: true })).toBeVisible()
    await expect(statusCard.getByRole('button', { name: 'Refresh' })).toHaveCount(0)
    await expect(reset).toHaveCount(0)

    status = { state: 'trial', tier: 'trial', daysRemaining: 7 }
    await page.reload()
    await expect(statusCard.getByText('Trial', { exact: true }).first()).toBeVisible()
    await expect(reset).toHaveCount(0)

    status = { state: 'paid_expired', tier: 'paid', daysRemaining: 0 }
    await page.reload()
    await expect(statusCard.getByText('License Expired', { exact: true })).toBeVisible()
    await expect(reset).toHaveCount(0)

    status = { state: 'trial_expired', tier: 'trial', daysRemaining: 0 }
    await page.reload()
    await expect(statusCard.getByText('Trial Expired', { exact: true })).toBeVisible()
    await expect(reset).toBeVisible()
    await reset.click()
    await page.getByRole('button', { name: 'OK' }).click()
    await expect(reset).toHaveCount(0)
    await expect(statusCard.getByText('Trial', { exact: true }).first()).toBeVisible()
  })
})
