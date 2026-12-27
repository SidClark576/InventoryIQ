import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures/auth'

// The server's plan switch and Google Play are faked here; tests/unit cover the server side of both.
const FREE = { id: 'free', items: 100, seats: 2 }
const PRO = { id: 'pro', items: null, seats: 5, expiresAt: Date.UTC(2099, 0, 15, 12) / 1000, renews: true }

async function givePlan(page: Page, plan: () => object) {
  await page.route(/\/proxy\/orgs$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, orgs: body.orgs.map((org: object) => ({ ...org, plan: plan() })) } })
  })
}

type Owned = { productIdentifier: string; purchaseToken: string; purchaseState: string; isAcknowledged: boolean }
type Bought = { productIdentifier: string; appAccountToken: string; oldPurchaseToken?: string; replacementMode?: string }
declare global {
  interface Window { bought?: Bought }
}

/** The Android app with a fake Google Play plugin; everything above the plugin is the real code. */
async function pretendAndroid(page: Page, { owned = [], fails = '' }: { owned?: Owned[]; fails?: string } = {}) {
  const module = (body: string) => ({ contentType: 'text/javascript', body })
  await page.route(/\/src\/native-app\.ts/, (route) => route.fulfill(module('export const isNativeApp = () => true')))
  await page.route(/\/src\/native\.ts/, (route) =>
    route.fulfill(module('export const startNative = async () => {}; export const onLinkOpened = async () => ({ remove() {} })')))
  await page.route(/\/src\/native-ads\.ts/, (route) =>
    route.fulfill(module(`export const showTodayAd = async (slot) => { slot.textContent = 'Ad' };
      export const needsAdChoices = async () => false; export const openAdChoices = async () => {}`)))
  await page.route(/native-purchases\.js/, (route) =>
    route.fulfill(module(`
      const row = (product, unitString, priceString, trial) => ({ planIdentifier: product, identifier: unitString, priceString,
        offerToken: product + unitString, subscriptionPeriod: { numberOfUnits: 1, unitString },
        introductoryPrice: trial ? { price: 0, subscriptionPeriod: { numberOfUnits: 14, unitString: 'day' } } : null });
      export const PURCHASE_TYPE = { SUBS: 'subs' };
      export const NativePurchases = {
        getProducts: async () => ({ products: [row('panindo_pro', 'month', '₱199.00', true), row('panindo_pro', 'year', '₱1,990.00'),
          row('panindo_business', 'month', '₱599.00'), row('panindo_business', 'year', '₱5,990.00')] }),
        getPurchases: async () => ({ purchases: ${JSON.stringify(owned)} }),
        purchaseProduct: async (options) => {
          if ('${fails}') throw Object.assign(new Error('raw plugin text'), { code: '${fails}' });
          window.bought = options;
          return { purchaseToken: 'new-token' };
        },
      };`)))
  const sent: string[] = []
  await page.route(/\/proxy\/orgs\/[^/]+\/subscription$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    sent.push(route.request().postDataJSON().purchaseToken)
    await route.fulfill({ json: { plan: 'pro' }, headers: { 'access-control-allow-origin': '*' } })
  })
  return sent
}

test.describe('Plans', () => {
  // A stubbed request can still be open when a test ends.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

  test('without a plan from the server there is no Plan entry and Insights stays open', async ({ authenticatedPage: page }) => {
    test.skip(process.env.PLANS_ON === '1', 'this server has plans switched on')
    await page.locator('#nav-email').first().click()
    await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Plan' })).toHaveCount(0)
  })

  test('Free on the web: shows the limit, sells nothing, and points Insights to Plan', async ({ page, baseURL }) => {
    await givePlan(page, () => FREE)
    await page.goto('/login')
    await login(page)
    await page.goto(`${baseURL}/insights`)
    await page.getByRole('main').getByRole('link', { name: 'See plans' }).click()
    await expect(page.getByRole('heading', { name: 'Free' })).toBeVisible()
    await expect(page.getByText(/\d+ of 100 items/)).toBeVisible()
    await expect(page.getByText('Plans are bought and changed in the Panindo Android app.')).toBeVisible()
    await expect(page.getByRole('button', { name: /Get|trial/ })).toHaveCount(0)
    await page.goto('/today')
    await expect(page.locator('#today-status')).toBeVisible()
    await expect(page.getByTestId('today-ad')).toHaveCount(0)
  })

  test('Android: a Free store sees one ad on Today; buying Pro removes it', async ({ page }) => {
    let plan: object = FREE
    await givePlan(page, () => plan)
    const sent = await pretendAndroid(page)
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto('/login')
    await login(page)
    await expect(page.getByTestId('today-ad')).toHaveText('Ad')

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click()
    await page.getByRole('button', { name: 'Plan', exact: true }).click()
    await expect(page).toHaveURL(/\/plan$/)
    await expect(page.getByText('Free for the trial, then ₱199.00 a month unless you cancel first.')).toBeVisible()
    await page.getByRole('button', { name: 'Yearly' }).click()
    await expect(page.getByText('₱1,990.00')).toBeVisible()
    await page.getByRole('button', { name: 'Monthly' }).click()

    plan = PRO
    await page.getByRole('button', { name: 'Start 14-day free trial' }).click()
    await expect(page.getByText("You're on Pro. Thank you!")).toBeVisible()
    const bought = await page.evaluate(() => window.bought)
    expect(bought?.productIdentifier).toBe('panindo_pro')
    expect(bought?.appAccountToken).toMatch(/^[0-9a-f]{64}$/)
    expect(bought?.oldPurchaseToken).toBeUndefined()
    expect(sent).toEqual(['new-token'])
    await expect(page.getByText('Renews on')).toContainText('2099')
    await expect(page.getByRole('button', { name: 'Get Business' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Pro' })).toHaveCount(1)

    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Today' }).click()
    await expect(page.locator('#today-status')).toBeVisible()
    await expect(page.getByTestId('today-ad')).toHaveCount(0)
  })

  const pro = { productIdentifier: 'panindo_pro', purchaseToken: 'pro-token', purchaseState: '1', isAcknowledged: true }

  test('Android: upgrading replaces the old subscription instead of adding one', async ({ page }) => {
    await givePlan(page, () => PRO)
    const sent = await pretendAndroid(page, { owned: [pro] })
    await openPlan(page)
    await page.getByRole('button', { name: 'Get Business' }).click()
    await expect.poll(() => sent).toEqual(['new-token'])
    const bought = await page.evaluate(() => window.bought)
    expect([bought?.productIdentifier, bought?.oldPurchaseToken, bought?.replacementMode]).toEqual(['panindo_business', 'pro-token', 'CHARGE_PRORATED_PRICE'])
  })

  test('Android: no second subscription when another Google account pays', async ({ page }) => {
    await givePlan(page, () => PRO)
    const sent = await pretendAndroid(page)
    await openPlan(page)
    await page.getByRole('button', { name: 'Get Business' }).click()
    await expect(page.getByText(/Another Google account pays for this store's plan/)).toBeVisible()
    expect(await page.evaluate(() => window.bought)).toBeUndefined()
    expect(sent).toEqual([])
  })

  test('Android: a purchase the server never heard of is reported at the next start, without buying again', async ({ page }) => {
    await givePlan(page, () => PRO)
    const sent = await pretendAndroid(page, { owned: [pro, { ...pro, productIdentifier: 'panindo_business', purchaseToken: 'lost', isAcknowledged: false }] })
    await openPlan(page)
    await expect.poll(() => [...new Set(sent)]).toEqual(['lost'])
    expect(await page.evaluate(() => window.bought)).toBeUndefined()
  })

  test('Android: a failed payment is explained and nothing new is sold', async ({ page }) => {
    await givePlan(page, () => ({ ...FREE, paymentProblem: true }))
    await pretendAndroid(page)
    await openPlan(page)
    await expect(page.getByText(/Google couldn't take the last payment/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Change or cancel in Google Play' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Get|trial/ })).toHaveCount(0)
  })

  test('Android: closing the payment sheet says nothing; a real problem gets plain words', async ({ page }) => {
    await givePlan(page, () => FREE)
    await pretendAndroid(page, { fails: 'ITEM_ALREADY_OWNED' })
    await openPlan(page)
    await page.getByRole('button', { name: 'Start 14-day free trial' }).click()
    await expect(page.getByText(/This Google account already has this subscription/)).toBeVisible()
    await expect(page.getByText('raw plugin text')).toHaveCount(0)
  })
})

async function openPlan(page: Page) {
  await page.goto('/login')
  await login(page)
  await page.goto('/plan')
  await expect(page.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible()
}

async function login(page: Page) {
  await page.locator('#login-email').fill(process.env.EVAL_EMAIL!)
  await page.locator('#login-password').fill(process.env.EVAL_PASSWORD!)
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.waitForURL(/\/today/, { timeout: 20000 })
}
