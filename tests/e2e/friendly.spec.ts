import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { test, expect } from '../fixtures/auth'

const API = process.env.VITE_API_BASE ?? ''
const PASSWORD = 'E2eFriendly1'
const ORIGINAL = 'Lucky Me Pancit Canton Original'
const CHILIMANSI = 'Lucky Me Pancit Canton Chilimansi'
const PHONES = [320, 360, 375, 390, 412]
const HIDDEN_FIELDS = ['#n-barcode', '#n-threshold', '#n-category', '#n-expires', '#n-description']

type Seed = { name: string; category: string; quantity: number; lowStockThreshold: number; price: number }
type Store = { email: string; ids: Record<string, string> }

const SHELF: Seed[] = [
  { name: ORIGINAL, category: 'Noodles', quantity: 12, lowStockThreshold: 20, price: 16 },
  { name: CHILIMANSI, category: 'Noodles', quantity: 9, lowStockThreshold: 20, price: 16 },
  { name: 'Youngstown Corned Beef 150g', category: 'Canned Goods', quantity: 1, lowStockThreshold: 8, price: 32 },
  { name: 'Argentina Corned Beef 150g', category: 'Canned Goods', quantity: 180, lowStockThreshold: 10, price: 40 },
  { name: 'Milo Sachet 22g', category: 'Drinks', quantity: 24, lowStockThreshold: 5, price: 10 },
]

async function register(request: APIRequestContext): Promise<string> {
  expect(API, 'these tests add data: run them on the local stack only').toMatch(/^http:\/\/(localhost|127\.0\.0\.1):/)
  const email = `e2e-friendly-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`
  expect((await request.post(`${API}/auth/register`, { data: { email, password: PASSWORD } })).ok()).toBe(true)
  return email
}

async function newStore(request: APIRequestContext) {
  const email = await register(request)
  const { token } = await (await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } })).json()
  const session = { 'X-Session-Token': token }
  const { orgs } = await (await request.get(`${API}/proxy/orgs`, { headers: session })).json()
  return { email, headers: { ...session, 'X-IQ-Org': orgs[0].orgID } }
}

async function addItem(request: APIRequestContext, headers: Record<string, string>, data: Seed): Promise<string> {
  const added = await request.post(`${API}/proxy/items`, { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data })
  expect(added.ok()).toBe(true)
  return (await added.json()).item.itemID
}

async function stockedStore(request: APIRequestContext): Promise<Store> {
  const { email, headers } = await newStore(request)
  const ids: Record<string, string> = {}
  for (const data of SHELF) ids[data.name] = await addItem(request, headers, data)
  const sold = await request.put(`${API}/proxy/items/${ids['Youngstown Corned Beef 150g']}`, {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: { delta: -1, notes: 'Sold 1' },
  })
  expect(sold.ok()).toBe(true)
  return { email, ids }
}

async function logIn(page: Page, email: string, width = 360, height = 740) {
  await page.setViewportSize({ width, height })
  await page.goto('/login')
  await page.locator('#login-email').fill(email)
  await page.locator('#login-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.waitForURL(/\/(onboarding|today)/, { timeout: 20000 })
}

async function open(page: Page, path: string) {
  await page.goto(path)
  await expect(page.locator('#main h1')).toBeVisible({ timeout: 20000 })
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0, { timeout: 20000 })
  if (path.includes('new=1')) await expect(page.locator('#n-name')).toBeVisible()
  if (path.includes('item=')) await expect(page.locator('#item-quantity')).toBeVisible()
  await settled(page)
}

const settled = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity))

const bigText = (page: Page) => page.addStyleTag({ content: 'html{font-size:200%}' })
/** Android's font size setting: the text grows, but rem spacing and container sizes do not. */
const phoneText = (page: Page, scale: number) =>
  page.evaluate((times) => {
    const sizes = [...document.querySelectorAll<HTMLElement>('body *')].map((el) => [el, parseFloat(getComputedStyle(el).fontSize)] as const)
    for (const [el, size] of sizes) el.style.setProperty('font-size', `${size * times}px`, 'important')
  }, scale)
const sideways = (page: Page) =>
  page.evaluate(() => {
    const boxes = [...document.querySelectorAll('[role="dialog"], [role="dialog"] *')].filter((el) => getComputedStyle(el).overflowY === 'auto')
    return Math.max(document.documentElement.scrollWidth - window.innerWidth, ...boxes.map((el) => el.scrollWidth - el.clientWidth))
  })
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const rowOf = (page: Page, name: string) => page.locator('#inventory-table tr[data-item-id]', { hasText: name })

const splitWords = (target: Locator) =>
  target.evaluateAll((links) =>
    links.flatMap((link) => {
      const node = document.createTreeWalker(link, NodeFilter.SHOW_TEXT).nextNode()!
      return [...node.textContent!.matchAll(/\S+/g)].flatMap(({ 0: word, index }) => {
        const range = document.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + word.length)
        return range.getClientRects().length > 1 ? [word] : []
      })
    }))

async function clipped(target: Locator): Promise<string[]> {
  await expect(target.first()).toBeVisible()
  return target.evaluateAll((elements) =>
    elements.flatMap((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const text = range.getBoundingClientRect()
      const label = element.textContent ?? ''
      const inline = getComputedStyle(element).display === 'inline'
      if (!inline && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)) return [`${label}: own box`]
      if (text.left < -1 || text.right > window.innerWidth + 1) return [`${label}: screen`]
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        const box = parent.getBoundingClientRect()
        if (style.overflowX !== 'visible' && (text.left < box.left - 1 || text.right > box.right + 1)) return [`${label}: ${parent.className}`]
        if (['hidden', 'clip'].includes(style.overflowY) && (text.top < box.top - 1 || text.bottom > box.bottom + 1)) return [`${label}: ${parent.className}`]
      }
      return []
    }),
  )
}

async function placement(name: Locator, control: Locator): Promise<'beside' | 'dropped' | 'overlapping'> {
  const a = (await name.boundingBox())!
  const b = (await control.boundingBox())!
  const middle = b.y + b.height / 2
  if (b.y >= a.y + a.height - 1) return 'dropped'
  const apart = b.x >= a.x + a.width - 1
  return apart && middle > a.y && middle < a.y + a.height ? 'beside' : 'overlapping'
}

const stockParts = (row: Locator) =>
  [row.locator('td', { has: row.page().getByRole('link') }).first(), row.getByRole('button', { name: /^Sold one/ }).locator('..')] as const
const restockParts = (row: Locator) =>
  [row.getByRole('link').first().locator('..'), row.getByRole('button', { name: 'Receive' })] as const

const stuckGroupHeader = (page: Page) =>
  page.evaluate(() => {
    const group = document.querySelector('#inventory-table tbody')!
    window.scrollTo(0, window.scrollY + group.getBoundingClientRect().top)
    const header = group.querySelector('button[aria-expanded]')!
    const { left, right, top, bottom } = header.getBoundingClientRect()
    const corners = [[left + 24, top + 2], [right - 24, top + 2], [left + 24, bottom - 2], [right - 24, bottom - 2]]
    return {
      stuck: top > group.getBoundingClientRect().top + 1,
      covered: corners.some(([x, y]) => !header.contains(document.elementFromPoint(x, y))),
    }
  })

let store: Store
test.beforeAll(async ({ request }) => {
  store = await stockedStore(request)
})

test('no screen slides sideways on small phones and the tabs stay in view', async ({ page }) => {
  test.setTimeout(90000)
  await logIn(page, store.email)
  const paths = ['/today', '/stock', '/activity', '/team', '/insights', '/plan', '/stock?new=1', `/stock?item=${store.ids[ORIGINAL]}`]
  for (const path of paths) {
    await open(page, path)
    for (const width of PHONES) {
      await page.setViewportSize({ width, height: 740 })
      expect(await sideways(page), `${path} at ${width}`).toBeLessThanOrEqual(0)
      const bar = (await page.locator('nav[aria-label="Main"]:visible, nav.fixed').first().boundingBox())!
      expect(bar.x >= 0 && bar.x + bar.width <= width && bar.y + bar.height <= 740, `tabs on ${path} at ${width}`).toBe(true)
    }
  }
})

test('item names are whole on a phone, with their controls beside them', async ({ page }) => {
  await logIn(page, store.email)
  await open(page, '/stock')
  for (const name of [ORIGINAL, CHILIMANSI]) await expect(rowOf(page, name)).toHaveCount(1)
  const names = page.locator('#inventory-table tr[data-item-id] a:not([aria-label])')
  expect(await names.count()).toBe(SHELF.length)
  expect(await clipped(names)).toEqual([])
  await expect(rowOf(page, ORIGINAL).getByText('Noodles')).toBeHidden()
  await expect(rowOf(page, ORIGINAL).getByText('Low', { exact: true }).first()).toBeVisible()
  await expect(rowOf(page, 'Youngstown').getByText('Out', { exact: true }).first()).toBeVisible()
  for (const row of await page.locator('#inventory-table tr[data-item-id]').all()) {
    expect(await placement(...stockParts(row)), (await row.textContent()) ?? '').toBe('beside')
  }
  const filters = page.getByRole('group', { name: 'Filter by status' }).getByRole('button')
  await expect(filters).toHaveCount(5)
  const tops = await filters.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top))
  expect(new Set(tops).size).toBe(1)

  await open(page, '/stock?group=status')
  await expect(rowOf(page, ORIGINAL).getByText('Noodles')).toBeVisible()

  await open(page, '/today')
  const rows = page.locator('#restock-list > li')
  for (const name of [ORIGINAL, CHILIMANSI]) await expect(rows.filter({ hasText: name })).toHaveCount(1)
  expect(await clipped(rows.getByRole('link').filter({ hasText: /./ }))).toEqual([])
  for (const row of await rows.all()) expect(await placement(...restockParts(row)), (await row.textContent()) ?? '').toBe('beside')
  await expect(page.locator('#recent-activity li')).toHaveCount(6)
  expect(await clipped(page.locator('#recent-activity li a'))).toEqual([])
})

test('at 1280px names stay on one line and the category line stays', async ({ page }) => {
  await logIn(page, store.email, 1280, 800)
  await open(page, '/stock')
  const name = rowOf(page, ORIGINAL).getByRole('link').first()
  expect((await name.boundingBox())!.height).toBeLessThan(24)
  await expect(rowOf(page, ORIGINAL).getByText('Noodles')).toBeVisible()
})

test('text at double size stays readable on a 360px phone', async ({ page }) => {
  test.setTimeout(60000)
  await logIn(page, store.email)

  await open(page, '/today')
  await expect(page.locator('#restock-list > li')).toHaveCount(3)
  await bigText(page)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  expect(await clipped(page.locator('#stat-total, #stat-low, #stat-out, #stat-value'))).toEqual([])
  expect(await clipped(page.locator('#restock-list a, #recent-activity li a').filter({ hasText: /./ }))).toEqual([])
  expect(await clipped(page.locator('#restock-list').getByRole('button', { name: 'Receive' }))).toEqual([])
  for (const row of await page.locator('#restock-list > li').all()) expect(await placement(...restockParts(row))).toBe('dropped')

  await open(page, '/stock')
  await expect(rowOf(page, ORIGINAL)).toHaveCount(1)
  await bigText(page)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  expect(await clipped(page.locator('#btn-add-new'))).toEqual([])
  expect(await clipped(page.locator('#inventory-table tr[data-item-id] a'))).toEqual([])
  expect(await clipped(page.locator('#inventory-table tr[data-item-id] button'))).toEqual([])
  for (const row of await page.locator('#inventory-table tr[data-item-id]').all()) expect(await placement(...stockParts(row))).toBe('dropped')
  expect(await stuckGroupHeader(page)).toEqual({ stuck: true, covered: false })

  await open(page, `/stock?item=${store.ids['Argentina Corned Beef 150g']}`)
  await bigText(page)
  const sheet = page.getByRole('dialog')
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  await expect(page.locator('#item-quantity')).toHaveText('180')
  expect(await clipped(page.locator('#item-quantity'))).toEqual([])
  expect(await clipped(sheet.getByRole('heading', { level: 2 }))).toEqual([])
  expect(await clipped(sheet.getByRole('button', { name: /^(Add|Remove)$/ }))).toEqual([])

  await open(page, '/stock?new=1')
  await bigText(page)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  expect(await clipped(sheet.getByRole('button', { name: /^(Add item|Cancel|Scan|More details)$/ }))).toEqual([])
})

test('a stuck group header sits below the search bar at normal text', async ({ page }) => {
  await logIn(page, store.email, 320, 400)
  await open(page, '/stock')
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 400 })
    expect(await stuckGroupHeader(page), `at ${width}`).toEqual({ stuck: true, covered: false })
    await expect(page.locator('#inv-search')).toBeInViewport({ ratio: 1 })
  }
})

for (const scale of [1.3, 2]) {
  test(`Android font size at ${scale * 100}% cuts no amount and splits no word at 360px`, async ({ page }) => {
    await logIn(page, store.email)
    await open(page, '/today')
    await expect(page.locator('#restock-list > li')).toHaveCount(3)
    await phoneText(page, scale)
    expect(await sideways(page)).toBeLessThanOrEqual(0)
    expect(await clipped(page.locator('#stat-total span, #stat-low span, #stat-out span, #stat-value span'))).toEqual([])
    expect(await splitWords(page.locator('#restock-list a').filter({ hasText: /./ }))).toEqual([])

    await open(page, '/stock')
    await expect(rowOf(page, 'Argentina Corned Beef 150g')).toHaveCount(1)
    await phoneText(page, scale)
    expect(await sideways(page)).toBeLessThanOrEqual(0)
    expect(await splitWords(page.locator('#inventory-table tr[data-item-id] td:nth-child(2) a'))).toEqual([])
  })
}

test('tab labels, Undo and the main buttons are big enough on a phone', async ({ page }) => {
  await logIn(page, store.email)
  await open(page, '/today')
  const sizes = () =>
    nav(page).evaluate((bar) =>
      [...bar.querySelectorAll('a, button'), ...bar.querySelectorAll('.bg-warning')].map((el) => parseFloat(getComputedStyle(el).fontSize)),
    )
  await expect(nav(page).locator('.bg-warning')).toBeVisible()
  const before = await sizes()
  expect(before).toHaveLength(6)
  expect(Math.min(...before)).toBeGreaterThanOrEqual(12)
  const tall = async (button: Locator) => expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(48)
  await tall(page.locator('#restock-list').getByRole('button', { name: 'Receive' }).first())
  await bigText(page)
  expect(await sizes()).toEqual(before.map((size) => size * 2))
  expect(await clipped(nav(page).locator('a, button'))).toEqual([])

  await open(page, '/stock')
  await tall(page.locator('#btn-add-new'))
  await rowOf(page, 'Milo').getByRole('button', { name: /^Received one/ }).click()
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await expect(undo).toBeVisible()
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await undo.click()
  await expect(page.getByText('is back to 24')).toBeVisible()

  await open(page, `/stock?item=${store.ids[ORIGINAL]}`)
  await tall(page.getByRole('button', { name: 'Remove', exact: true }))
  await tall(page.getByRole('button', { name: 'Add', exact: true }))
  await open(page, '/stock?new=1')
  await tall(page.getByRole('dialog').getByRole('button', { name: 'Add item' }))
})

test('plain words: store and sold', async ({ page }) => {
  await page.goto('/login')
  await expect(page.locator('#auth-subtitle')).toHaveText("Know what's in your store")
  await logIn(page, store.email)
  await open(page, `/stock?item=${store.ids[ORIGINAL]}`)
  await expect(page.getByRole('button', { name: 'Sold', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Used', exact: true })).toHaveCount(0)
  for (const path of ['/today', '/stock', '/activity', '/team']) {
    await open(page, path)
    await expect(page.getByText(/organi[sz]ation/i)).toHaveCount(0)
  }
  await nav(page).getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('dialog').getByText('Store', { exact: true })).toBeVisible()
})

test('a new store gets three start steps that tick off, then the card goes', async ({ page, request }) => {
  test.setTimeout(60000)
  const email = await register(request)
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const wrong = document.body?.innerText.match(/All stocked|Nothing to restock|No items yet/)?.[0]
      if (wrong && !sessionStorage.getItem('e2e-sold')) sessionStorage.setItem('e2e-wrong', wrong)
    }).observe(document, { childList: true, subtree: true, characterData: true })
  })
  await page.route('**/proxy/transactions', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await logIn(page, email)
  await open(page, '/today')
  const card = page.getByRole('region', { name: '3 steps to start' })
  const done = card.getByRole('listitem').filter({ hasText: 'Done' })
  await expect(page.locator('#today-status')).toHaveText("Let's set up your store")
  await expect(card.getByRole('listitem')).toHaveCount(3)
  await expect(done).toHaveCount(0)
  const action = card.getByRole('button')
  expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(48)

  await action.click()
  await page.locator('#n-name').fill('Milo Sachet 22g')
  const refreshed = page.waitForResponse(/\/proxy\/transactions$/)
  await page.getByRole('dialog').getByRole('button', { name: 'Add item' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(done).toHaveText(/Add your items/)
  await refreshed
  await page.unroute('**/proxy/transactions')
  await expect(done).toHaveCount(1)

  await action.click()
  await expect(page).toHaveURL(/\/stock$/)
  await rowOf(page, 'Milo').getByRole('button', { name: /^Received one/ }).click()
  await nav(page).getByRole('link', { name: /Today/ }).click()
  await expect(done).toHaveCount(2)
  await expect(page.locator('#today-status')).toHaveText("Let's set up your store")

  await action.click()
  await page.getByText('0 → 1').waitFor()
  await page.evaluate(() => sessionStorage.setItem('e2e-sold', '1'))
  await rowOf(page, 'Milo').getByRole('button', { name: /^Received one/ }).click()
  await page.getByText('1 → 2').waitFor()
  await rowOf(page, 'Milo').getByRole('link').first().click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByText('Sold 1').first()).toBeVisible()
  await page.goto('/today')
  await expect(page.locator('#today-status')).toHaveText('1 item needs restocking')
  await expect(card).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('e2e-wrong'))).toBeNull()

  await open(page, '/stock')
  await rowOf(page, 'Milo').getByRole('button', { name: /^Sold one/ }).click()
  await page.getByText('1 → 0').waitFor()
  await open(page, '/today')
  await expect(page.locator('#today-status')).toHaveText('1 item needs restocking')
  await expect(card).toHaveCount(0)
})

test('on a weak signal the numbers show at once and only the headline waits for activity', async ({ page, request }) => {
  const { email, headers } = await newStore(request)
  await addItem(request, headers, { name: 'Milo Sachet 22g', category: 'Drinks', quantity: 24, lowStockThreshold: 5, price: 10 })
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/proxy/transactions', async (route) => {
    await held
    await route.continue()
  })
  await logIn(page, email)
  const headline = page.locator('#today-status')
  const items = page.waitForResponse(/\/proxy\/items$/)
  await page.goto('/today')
  await items
  const start = Date.now()
  await expect(page.locator('#stat-total')).toHaveText('1', { timeout: 1500 })
  await expect(page.getByText('Nothing to restock')).toBeVisible({ timeout: 500 })
  await expect(headline).toHaveCount(0)
  await headline.waitFor({ timeout: 4000 - (Date.now() - start) })
  await expect(headline).toHaveText('All stocked')
  answer()
  await expect(headline).toHaveText("Let's set up your store")
  await expect(page.getByText('3 steps to start')).toBeVisible()

  await page.unroute('**/proxy/transactions')
  await page.route('**/proxy/transactions', (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, json: {} }))
  await page.reload()
  await expect(page.locator('#stat-total')).toHaveText('1')
  await expect(headline).toHaveText('All stocked', { timeout: 1500 })
})

test('no start steps for a store in use, or when activity or items fail to load', async ({ authenticatedPage: page, request }) => {
  await open(page, '/today')
  await expect(page.locator('#today-status')).toHaveText(/restocking|All stocked/)
  await expect(page.getByText('3 steps to start')).toHaveCount(0)

  const email = await register(request)
  for (const path of ['items', 'transactions']) {
    await page.evaluate(() => sessionStorage.clear())
    await page.route(`**/proxy/${path}`, (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, json: {} }))
    await logIn(page, email)
    await open(page, '/today')
    await expect(page.locator('#today-status')).toHaveText(path === 'items' ? "Stock couldn't load" : 'No items yet')
    await expect(page.getByText('3 steps to start')).toHaveCount(0)
    await expect(page.getByText(/All stocked|Nothing to restock/)).toHaveCount(0)
    await page.unroute(`**/proxy/${path}`)
  }
})

test('switching to a store in use never shows the start steps of the store before', async ({ page }) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  const orgs = [{ orgID: 'new', name: 'New store', role: 'owner' }, { orgID: 'busy', name: 'Busy store', role: 'owner' }]
  const answer = (path: string | RegExp, body: (orgID?: string) => unknown, wait = 0) =>
    page.route(path, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback()
      const orgID = route.request().headers()['x-iq-org']
      if (orgID === 'busy') await new Promise((resolve) => setTimeout(resolve, wait))
      await route.fulfill({ status: 200, headers: cors, json: body(orgID) })
    })
  await logIn(page, store.email, 1280, 800)
  await answer(/\/proxy\/orgs$/, () => ({ orgs }))
  await answer(/\/proxy\/orgs\/\w+\/switch$/, () => ({ org: orgs[1] }))
  await answer(/\/proxy\/items$/, (orgID) => (orgID === 'busy' ? [{ itemID: 'a', name: 'Milo', quantity: 50, lowStockThreshold: 5, version: 1 }] : []))
  await answer(/\/proxy\/transactions$/, (orgID) => (orgID === 'busy' ? [{ transactionID: 't', changeType: 'stock_out', quantityDelta: -1 }] : []), 2000)
  await page.evaluate(() => sessionStorage.setItem('currentOrg', 'new'))
  await open(page, '/today')
  await expect(page.getByText('3 steps to start')).toBeVisible()

  const items = page.waitForResponse((response) => /\/proxy\/items$/.test(response.url()) && response.request().headers()['x-iq-org'] === 'busy')
  await page.locator('#org-select').click()
  await page.getByRole('option', { name: 'Busy store' }).click()
  await items
  await page.waitForTimeout(700)
  expect(await page.getByText('3 steps to start').count()).toBe(0)
  await expect(page.locator('#today-status')).toHaveText('All stocked')
})

test('Add item is short, opens More details when needed and says it worked', async ({ page }) => {
  await logIn(page, store.email)
  await open(page, '/stock?new=1')
  const sheet = page.getByRole('dialog')
  const more = sheet.getByRole('button', { name: 'More details' })
  for (const id of ['#n-name', '#n-quantity', '#n-price']) await expect(page.locator(id)).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Scan' })).toBeVisible()
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  for (const id of HIDDEN_FIELDS) await expect(page.locator(id)).toBeHidden()
  const submit = sheet.locator('button[type="submit"]')
  const box = (await submit.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(740)

  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  for (const id of HIDDEN_FIELDS) await expect(page.locator(id)).toBeVisible()
  const name = `E2E added ${Date.now()}`
  await page.locator('#n-name').fill(name)
  await page.locator('#n-threshold').fill('-1')
  await more.click()
  await submit.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#n-threshold')).toBeFocused()
  await expect(sheet.getByRole('alert')).toBeInViewport()
  await page.locator('#n-threshold').fill('5')

  await page.evaluate(() => {
    const labels: string[] = []
    Object.assign(window, { labels })
    new MutationObserver(() => {
      const button = document.querySelector('[role="dialog"] button[type="submit"]')
      if (button) labels.push(`${button.textContent}${button.querySelector('svg') ? ' ✓' : ''}`)
      if (button?.textContent === 'Added' && getComputedStyle(button).opacity !== '1') labels.push('faded')
      const inView = button && button.getBoundingClientRect().top < window.innerHeight
      if (inView && document.querySelector('[data-sonner-toast][data-type="success"]')) labels.push('covered by the toast')
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  const labels = () => page.evaluate(() => [...new Set((window as unknown as { labels: string[] }).labels)])
  let posts = 0
  let fail = true
  await page.route(/\/proxy\/items$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    posts += 1
    await new Promise((resolve) => setTimeout(resolve, 400))
    if (fail) return route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, json: { error: 'Down' } })
    return route.continue()
  })
  await submit.click()
  await expect(page.getByText("Couldn't add the item")).toBeVisible()
  await expect(submit).toHaveText('Add item')
  expect(await labels()).not.toContain('Added ✓')
  expect(posts).toBe(1)

  fail = false
  await page.evaluate(() => ((window as unknown as { labels: string[] }).labels.length = 0))
  await submit.dblclick()
  await expect(submit).toHaveText('Adding…')
  await expect(submit).toHaveText('Added')
  await expect(sheet).toHaveCount(0)
  await expect(page.getByText(`Added ${name}`)).toBeVisible()
  expect((await labels()).filter((label) => label !== 'Add item')).toEqual(['Adding…', 'Added ✓'])
  expect(posts).toBe(2)
  await expect(page).toHaveURL(/\/stock$/)
  await expect(rowOf(page, name)).toHaveCount(1)
})

test('closing Add item while it says Added goes back only once', async ({ page }) => {
  await logIn(page, store.email)
  await open(page, '/activity')
  await nav(page).getByRole('link', { name: 'Stock', exact: true }).click()
  await page.locator('#btn-add-new').click()
  await page.locator('#n-name').fill(`E2E closed ${Date.now()}`)
  await page.evaluate(() => {
    const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
    new MutationObserver((_, observer) => {
      if (submit.textContent !== 'Added') return
      observer.disconnect()
      setTimeout(() => document.querySelector<HTMLButtonElement>('[data-slot="drawer-close"]')!.click(), 550)
    }).observe(submit, { childList: true, subtree: true, characterData: true })
    submit.click()
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.waitForTimeout(1000)
  await expect(page).toHaveURL(/\/stock$/)
})

test('a scanned barcode opens More details', async ({ page }) => {
  await logIn(page, store.email)
  await page.evaluate(() => sessionStorage.setItem('iq_editItem', JSON.stringify({ barcode: '4800000000010' })))
  await open(page, '/stock?new=1')
  await expect(page.getByRole('button', { name: 'More details' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#n-barcode')).toHaveValue('4800000000010')
  await expect(page.locator('#n-barcode')).toBeVisible()
})

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`stock numbers roll once per change, motion: ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion })
    await logIn(page, store.email)
    const tap = (selector: string, button: string, times: number) =>
      page.evaluate(
        async ([number, press, count]) => {
          const target = document.querySelector(number as string)!
          const start = Number(target.textContent)
          for (let i = 0; i < Number(count); i += 1) {
            ;(document.querySelector(press as string) as HTMLButtonElement).click()
            await new Promise(requestAnimationFrame)
          }
          const rolls = target.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation && a.playState === 'running')
          return { moved: Number(target.textContent) - start, rolls: rolls.map((a) => Number(a.effect!.getComputedTiming().endTime)) }
        },
        [selector, button, times],
      )
    const check = ({ moved, rolls }: { moved: number; rolls: number[] }, expected: number) => {
      expect(moved).toBe(expected)
      expect(rolls).toHaveLength(reducedMotion === 'reduce' ? 0 : 1)
      for (const ms of rolls) expect(ms).toBeLessThanOrEqual(200)
    }
    await open(page, '/stock')
    const row = `tr[data-item-id="${store.ids['Milo Sachet 22g']}"]`
    check(await tap(`${row} a[aria-label]`, `${row} button[aria-label^="Received one"]`, 5), 5)
    check(await tap(`${row} a[aria-label]`, `${row} button[aria-label^="Sold one"]`, 5), -5)

    await open(page, `/stock?item=${store.ids['Milo Sachet 22g']}`)
    await page.getByRole('button', { name: 'Add', exact: true }).evaluate((button) => (button.id = 'e2e-add'))
    await page.getByRole('button', { name: 'Remove', exact: true }).evaluate((button) => (button.id = 'e2e-remove'))
    check(await tap('#item-quantity', '#e2e-add', 5), 5)
    check(await tap('#item-quantity', '#e2e-remove', 5), -5)
  })
}

test('empty screens show the boxes, one sentence and at most one main button', async ({ page, request }) => {
  const isEmpty = async (sentence: string) => {
    const box = page.locator('#main').getByText(sentence).locator('..')
    await expect(box).toBeVisible({ timeout: 20000 })
    await expect(box.locator('[data-empty-art]')).toHaveAttribute('aria-hidden', 'true')
    await expect(box.locator('p')).toHaveCount(1)
    expect((await box.locator('p').innerText()).match(/[.!?](\s|$)/g)?.length ?? 0).toBeLessThanOrEqual(1)
    expect(await box.locator('.bg-primary').count()).toBeLessThanOrEqual(1)
  }
  await logIn(page, store.email)
  await open(page, '/stock?q=zzzz')
  await isEmpty('No items match')
  await open(page, '/activity?q=zzzz')
  await isEmpty('Nothing matches those filters')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.locator('#tx-body')).toBeVisible()
  await expect(page.locator('#tx-search')).toHaveValue('')

  await page.route('**/proxy/items', (route) =>
    route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: [{ itemID: 'a', name: 'Milo', quantity: 50, lowStockThreshold: 5, version: 1 }] }))
  await open(page, '/today')
  await expect(page.locator('#today-status')).toHaveText('All stocked')
  await isEmpty('Nothing to restock')
  await page.unroute('**/proxy/items')

  await page.evaluate(() => sessionStorage.clear())
  await logIn(page, await register(request))
  await open(page, '/stock')
  await isEmpty('Your shelf is empty.')
  await open(page, '/activity')
  await isEmpty('No stock changes yet')
})
