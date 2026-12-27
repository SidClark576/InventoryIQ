import type { Locator, Page, Request } from '@playwright/test'
import { test, expect } from '../fixtures/auth'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Capacitor', { value: {}, configurable: true, writable: true })
    Object.defineProperty((window as unknown as { Capacitor: object }).Capacitor, 'isNativePlatform', {
      get: () => () => true,
      set: () => undefined,
    })
  })
})

async function goOffline(page: Page) {
  await page.route('**/*', (route) => (route.request().resourceType() === 'fetch' ? route.abort('internetdisconnected') : route.continue()))
}

const banner = (page: Page) => page.locator('[role=status]', { hasText: 'Offline.' })
const rows = (page: Page) => page.locator('#inventory-table tbody tr[data-item-id]')
const quantity = async (page: Page) => Number(await page.locator('#item-quantity').textContent())

async function openStock(page: Page) {
  await page.goto('/stock')
  await expect(rows(page).first(), 'the test account needs at least one item').toBeVisible({ timeout: 20000 })
}

async function openFirstItem(page: Page): Promise<number> {
  await rows(page).first().getByRole('link').first().click()
  await expect(page.locator('#item-quantity')).toBeVisible()
  return quantity(page)
}

test('stock changes made offline survive a restart and are sent once when the signal returns', async ({ authenticatedPage: page }) => {
  const sent: Request[] = []
  page.on('request', (request) => {
    if (request.method() === 'PUT') sent.push(request)
  })
  await openStock(page)
  await page.waitForTimeout(500)
  await goOffline(page)
  const before = await openFirstItem(page)
  await page.locator('#adjust-amount').fill('4')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('#item-quantity')).toHaveText(String(before + 4))
  await expect(banner(page)).toContainText("1 change will send when you're online", { timeout: 10000 })
  await expect(page.getByRole('button', { name: 'Delete item' })).toBeDisabled()

  await page.reload()
  await expect(page.locator('#item-quantity')).toHaveText(String(before + 4), { timeout: 20000 })
  await expect(banner(page)).toContainText('Showing stock from')

  await page.unroute('**/*')
  sent.length = 0
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 })
  expect(sent).toHaveLength(1)
  const body = sent[0].postDataJSON() as { delta: number; at: string }
  expect(body.delta).toBe(4)
  expect(new Date(body.at).toISOString()).toBe(body.at)
  const openStore = await page.evaluate(() => sessionStorage.getItem('currentOrg'))
  expect(openStore).toBeTruthy()
  expect(sent[0].headers()).toMatchObject({ 'x-iq-org': openStore, 'idempotency-key': expect.stringMatching(/^[0-9a-f-]{36}$/) })
  await page.reload()
  await expect(page.locator('#item-quantity')).toHaveText(String(before + 4), { timeout: 20000 })

  await page.locator('#adjust-amount').fill('4')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect.poll(() => sent.length, { timeout: 10000 }).toBe(2)
})

test('Today opened offline shows its numbers and headline without waiting for activity', async ({ authenticatedPage: page }) => {
  await page.route('**/proxy/items', (route) =>
    route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: [{ itemID: 'a', name: 'Milo', quantity: 50, lowStockThreshold: 5, version: 1 }] }))
  await page.goto('/today')
  await expect(page.locator('#today-status')).toHaveText('All stocked', { timeout: 20000 })
  await page.waitForTimeout(500)
  await goOffline(page)
  await page.route('**/proxy/transactions', () => new Promise<void>(() => {}))
  await page.reload()
  await expect(page.locator('#stat-total')).toHaveText('1', { timeout: 20000 })
  await expect(page.locator('#today-status')).toHaveText('All stocked', { timeout: 1500 })
  await expect(banner(page)).toBeVisible()
})

test('a change the server refuses is listed until the user discards it', async ({ authenticatedPage: page }) => {
  await openStock(page)
  await page.route('**/items/*', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, json: { error: 'Forbidden' } })
      : route.continue())
  const before = await openFirstItem(page)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('#item-quantity')).toHaveText(String(before + 1))
  await expect(page.getByText('1 change needs attention')).toBeAttached({ timeout: 10000 })
  await expect(page.locator('#item-quantity')).toHaveText(String(before))
  await page.goto('/stock')
  await page.getByRole('button', { name: 'Review' }).click()
  await expect(page.getByRole('dialog')).toContainText('You no longer have access')
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByText('1 change needs attention')).toHaveCount(0)
  await expect(page.locator('#main :focus')).toHaveCount(1)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByText('1 change needs attention')).toBeVisible()
})

for (const width of [390, 1280]) {
  test(`one of two refused changes can be discarded and taken back with the list open at ${width}px`, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height: 800 })
    await openStock(page)
    await page.route('**/items/*', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, json: { error: 'Forbidden' } })
        : route.continue())
    await openFirstItem(page)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByText('1 change needs attention')).toBeAttached({ timeout: 10000 })
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByText('2 changes need attention')).toBeAttached({ timeout: 10000 })
    await page.goBack()
    await page.getByRole('button', { name: 'Review' }).click()
    const list = page.getByRole('dialog', { name: 'Needs attention' }).getByRole('listitem')
    await expect(list).toHaveCount(2)
    await list.first().getByRole('button', { name: 'Discard' }).click()
    await expect(list).toHaveCount(1)
    await page.getByRole('button', { name: 'Undo', exact: true }).click({ timeout: 5000 })
    await expect(list).toHaveCount(2)
  })
}

test('the saved stock leaves the phone when the session expires', async ({ authenticatedPage: page }) => {
  const savedFiles = () =>
    page.evaluate(() => new Promise<string[]>((resolve, reject) => {
      const open = indexedDB.open('Disc')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const keys = open.result.transaction('FileStorage').objectStore('FileStorage').getAllKeys()
        keys.onsuccess = () => { open.result.close(); resolve(keys.result.map(String)) }
        keys.onerror = () => reject(keys.error)
      }
    }))
  await openStock(page)
  await expect.poll(savedFiles).toContainEqual(expect.stringContaining('stock.json'))
  await page.route('**/proxy/**', (route) =>
    route.fulfill({ status: 401, headers: { 'access-control-allow-origin': '*' }, json: { error: 'Expired' } }))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
  await expect.poll(savedFiles).not.toContainEqual(expect.stringContaining('stock.json'))
})

test('a change whose answer got lost is saved once, and undo takes it back', async ({ authenticatedPage: page }) => {
  await openStock(page)
  const before = await openFirstItem(page)
  let lost = 0
  await page.route('**/items/*', async (route) => {
    if (route.request().method() !== 'PUT' || lost) return route.continue()
    lost += 1
    await route.fetch()
    await route.abort('connectionreset')
  })
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(banner(page)).toContainText('1 change', { timeout: 10000 })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 })
  await expect(page.locator('#item-quantity')).toHaveText(String(before + 1))
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.locator('#item-quantity')).toHaveText(String(before))
  await page.waitForResponse((response) => response.request().method() === 'PUT')
  await page.reload()
  await expect(page.locator('#item-quantity')).toHaveText(String(before), { timeout: 20000 })
})

test('removing more than the server has left says so', async ({ authenticatedPage: page }) => {
  const list = page.waitForRequest((request) => request.method() === 'GET' && request.url().endsWith('/proxy/items'))
  await openStock(page)
  const { url, headers } = { url: (await list).url(), headers: (await list).headers() }
  const seeded = await openFirstItem(page)
  const itemID = new URL(page.url()).searchParams.get('item')
  const otherPhone = async (delta: number) => {
    const response = await page.request.put(`${url}/${itemID}`, {
      headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
      data: { delta, notes: 'Other phone' },
    })
    expect(response.ok()).toBe(true)
  }
  await otherPhone(5)
  await page.reload()
  await expect(page.locator('#item-quantity')).toHaveText(String(seeded + 5), { timeout: 20000 })
  const name = await page.getByRole('dialog').getByRole('heading').first().textContent()

  await goOffline(page)
  await page.locator('#adjust-amount').fill('4')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(banner(page)).toContainText('1 change will send', { timeout: 10000 })
  await otherPhone(-(seeded + 3))
  await page.unroute('**/*')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(`${name} is at 0`)).toBeVisible({ timeout: 15000 })
  await expect(page.getByText('You removed 4, but the latest stock had 2.')).toBeVisible()
  await expect(page.locator('#item-quantity')).toHaveText('0')
  if (seeded) await otherPhone(seeded)
})

test('a waiting list the phone cannot read is not overwritten by the next change', async ({ authenticatedPage: page }) => {
  await openStock(page)
  await page.evaluate(() => localStorage.setItem('capacitor-storage_outbox', '[]'))
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem
    Storage.prototype.getItem = function (key: string) {
      if (key === 'capacitor-storage_outbox') throw new Error('keystore')
      return read.call(this, key)
    }
  })
  await openStock(page)
  await goOffline(page)
  await openFirstItem(page)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText("Earlier changes on this phone can't be read right now.")).toBeVisible()
  expect(await page.evaluate(() => localStorage['capacitor-storage_outbox'])).toBe('[]')
})

test('an empty shelf turns off Add item and Import CSV while offline', async ({ authenticatedPage: page }) => {
  await page.route('**/proxy/items', (route) =>
    route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: [] }))
  await page.goto('/stock')
  const shelf = page.locator('#main').getByText('Your shelf is empty.').locator('..')
  await expect(shelf).toBeVisible({ timeout: 20000 })
  await expect(shelf.getByRole('button', { name: 'Import CSV' })).toBeEnabled()
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(shelf.getByRole('button', { name: 'Add item' })).toBeDisabled()
  await expect(shelf.getByRole('button', { name: 'Import CSV' })).toBeDisabled()
})

for (const width of [390, 1280]) {
  test(`buttons that need internet are off while offline at ${width}px`, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height: 800 })
    await openStock(page)

    const expectButtons = async (on: boolean) => {
      const check = (locator: Locator) => (on ? expect(locator).toBeEnabled() : expect(locator).toBeDisabled())
      await check(page.locator('#btn-add-new'))
      if (width >= 768) await check(page.getByRole('button', { name: 'Count stock' }))
      await page.getByRole('button', { name: 'More stock actions' }).click()
      if (width < 768) await check(page.getByRole('menuitem', { name: 'Count stock' }))
      for (const name of ['Manage categories', 'Import CSV', 'Show deleted']) await check(page.getByRole('menuitem', { name }))
      await page.keyboard.press('Escape')

      if (width >= 768) {
        const firstRow = rows(page).first().getByRole('checkbox')
        await firstRow.check()
        await page.getByRole('button', { name: 'More selection actions' }).click()
        await check(page.getByRole('menuitem', { name: 'Delete' }))
        await page.keyboard.press('Escape')
        await firstRow.uncheck()
      }

      await openFirstItem(page)
      await page.locator('#e-name').fill('Another name')
      await check(page.getByRole('button', { name: on ? 'Save changes' : 'Needs internet' }))
      await check(page.getByRole('button', { name: 'Delete item' }))
      await page.goBack()
      await expect(page.locator('#item-quantity')).toHaveCount(0)
    }

    await goOffline(page)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(banner(page)).toBeVisible()
    await expectButtons(false)

    await page.unroute('**/*')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(banner(page)).toHaveCount(0, { timeout: 15000 })
    await expectButtons(true)
  })
}
