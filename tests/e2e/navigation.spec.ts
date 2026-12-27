import { test, expect } from '../fixtures/auth'

const screens = [
  { path: '/today', heading: /restocking|All stocked|couldn't load/ },
  { path: '/stock', heading: 'Stock' },
  { path: '/activity', heading: 'Activity' },
  { path: '/insights', heading: null },
]

const renamed = [
  { from: '/dashboard', to: '/today' },
  { from: '/inventory', to: '/stock' },
  { from: '/transactions', to: '/activity' },
  { from: '/org', to: '/team' },
  { from: '/add-item', to: '/stock?new=1' },
  { from: '/dashboard.html', to: '/today' },
  { from: '/inventory.html', to: '/stock' },
  { from: '/transactions.html', to: '/activity' },
  { from: '/org.html', to: '/team' },
  { from: '/add-item.html', to: '/stock?new=1' },
  { from: '/insights.html', to: '/insights' },
]

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test.describe('Navigation', () => {
  for (const screen of screens) {
    test(`${screen.path} loads without redirect`, async ({ authenticatedPage: page }) => {
      await page.goto(screen.path, { waitUntil: 'domcontentloaded' })
      expect(page.url()).toMatch(new RegExp(`${escape(screen.path)}(?:\\?|#|$)`))
      if (screen.heading) {
        await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible({ timeout: 20000 })
      }
    })
  }

  test('nav links reach Today, Stock and Activity', async ({ authenticatedPage: page }) => {
    const nav = page.getByRole('navigation', { name: 'Main' }).first()
    await nav.getByRole('link', { name: 'Stock', exact: true }).click()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await nav.getByRole('link', { name: 'Activity' }).click()
    await expect(page).toHaveURL(/\/activity(?:\?|$)/)
    await nav.getByRole('link', { name: /Today/ }).click()
    await expect(page).toHaveURL(/\/today(?:\?|$)/)
  })

  test('Team appears in the nav only when organizations load', async ({ authenticatedPage: page }) => {
    // Listen only once the new page is in: the old page's response loses its body when it unloads.
    await page.goto('/today', { waitUntil: 'commit' })
    const res = await page.waitForResponse(/\/proxy\/orgs/)
    const orgs = res.ok() ? (((await res.json()) as { orgs?: unknown[] }).orgs?.length ?? 0) : 0
    const team = page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Team' })
    if (orgs > 0) await expect(team).toBeVisible({ timeout: 15000 })
    else await expect(team).toHaveCount(0)
  })

  test('on the website no signal hides Team, shows no offline banner and keeps Add item on', async ({ authenticatedPage: page }) => {
    await page.goto('/team')
    const team = page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Team' })
    await expect(team).toBeVisible({ timeout: 15000 })
    await page.route('**/proxy/orgs', (route) => route.abort('internetdisconnected'))
    await page.route('**/proxy/items', (route) => route.abort('internetdisconnected'))
    await page.route('**/proxy/orgs/*', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {} })
        : route.continue())
    await page.getByLabel('Store name').fill('Renamed store')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(team).toHaveCount(0)

    await page.goto('/stock')
    await expect(page.getByText("Can't reach Panindo")).toBeVisible({ timeout: 15000 })
    await expect(team).toHaveCount(0)
    await expect(page.locator('[role=status]', { hasText: 'Offline.' })).toHaveCount(0)
    await expect(page.locator('#btn-add-new')).toBeEnabled()
  })

  test('phone tab bar shows Today, Stock, Scan, Activity, More', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/today')
    const nav = page.getByRole('navigation', { name: 'Main' })
    await expect(nav.getByRole('link', { name: 'Today' })).toBeVisible({ timeout: 15000 })
    await expect(nav.getByRole('link', { name: 'Stock' })).toBeVisible()
    await expect(nav.getByRole('button', { name: 'Scan' })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'Activity' })).toBeVisible()
    await expect(nav.getByRole('button', { name: 'More' })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'Team' })).toHaveCount(0)
  })

  test('More opens Team, Insights, and account actions', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/today')
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click()
    const more = page.getByRole('navigation', { name: 'More' })
    await expect(more.getByRole('link', { name: 'Team' })).toBeVisible({ timeout: 15000 })
    await expect(more.getByRole('link', { name: 'Insights' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible()
  })

  test('phone Back during count with entered counts asks to stop counting', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/stock')
    await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible({ timeout: 20000 })
    await page.getByRole('button', { name: 'More stock actions' }).click()
    await page.getByRole('menuitem', { name: 'Count stock' }).click()
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
    await page.getByLabel(/^Counted /).first().fill('1')
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toBeVisible()
  })

  test('phone Back closes Review count and keeps counting', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/stock')
    await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible({ timeout: 20000 })
    await page.getByRole('button', { name: 'More stock actions' }).click()
    await page.getByRole('menuitem', { name: 'Count stock' }).click()
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
    await page.getByLabel(/^Counted /).first().fill('1')
    await page.getByRole('region', { name: 'Stock count' }).getByRole('button', { name: 'Review' }).click()
    await expect(page.getByRole('heading', { name: 'Review count' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('heading', { name: 'Review count' })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
  })

  test('phone Back closes stop-count confirm and stays on Stock', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/stock')
    await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible({ timeout: 20000 })
    await page.getByRole('button', { name: 'More stock actions' }).click()
    await page.getByRole('menuitem', { name: 'Count stock' }).click()
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
    await page.getByLabel(/^Counted /).first().fill('1')
    await page.getByRole('region', { name: 'Stock count' }).getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Stop counting?' })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Stock count' })).toBeVisible()
  })

  test('phone Back closes Manage categories and stays on Stock', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/stock')
    await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible({ timeout: 20000 })
    await page.getByRole('button', { name: 'More stock actions' }).click()
    await page.getByRole('menuitem', { name: 'Manage categories' }).click()
    await expect(page.getByRole('dialog').getByText('Manage categories')).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('dialog').getByText('Manage categories')).toHaveCount(0)
  })

  test('phone Back closes delete-category confirm and stays on Stock', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/stock')
    await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible({ timeout: 20000 })
    await page.getByRole('button', { name: 'More stock actions' }).click()
    await page.getByRole('menuitem', { name: 'Manage categories' }).click()
    await expect(page.getByRole('dialog').getByText('Manage categories')).toBeVisible()
    const del = page.getByRole('button', { name: /^Delete / }).first()
    await expect(del).toBeVisible()
    await del.click()
    await expect(page.getByRole('heading', { name: /^Delete / })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/stock(?:\?|$)/)
    await expect(page.getByRole('heading', { name: /^Delete / })).toHaveCount(0)
    await expect(page.getByRole('dialog').getByText('Manage categories')).toBeVisible()
  })

  for (const route of renamed) {
    test(`${route.from} redirects to ${route.to}`, async ({ authenticatedPage: page }) => {
      await page.goto(route.from)
      await expect(page).toHaveURL(new RegExp(`${escape(route.to)}(?:&|#|$)`), { timeout: 10000 })
    })
  }

  test('reset-password.html keeps its token', async ({ page }) => {
    await page.goto('/reset-password.html?token=x')
    await expect(page).toHaveURL(/\/reset-password\?token=x$/, { timeout: 10000 })
  })

  test('accept.html keeps its token', async ({ authenticatedPage: page }) => {
    await page.goto('/accept.html?token=x')
    await expect(page).toHaveURL(/\/accept\?token=x$/, { timeout: 10000 })
  })
})
