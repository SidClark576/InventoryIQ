import { test, expect } from '../fixtures/auth'

// Creates and deletes an account, so it runs only against dev:local. A skip under plain `npm run dev` proves nothing.
test('Delete account needs the right password, then the login stops working (dev:local only)', async ({ page }) => {
  const api = process.env.VITE_API_BASE ?? ''
  test.skip(!/^http:\/\/(localhost|127\.0\.0\.1):/.test(api), 'Deletes data: runs only on npm run dev:local')
  const email = `e2e-delete-${Date.now()}@example.com`
  const password = 'E2eDelete1'
  const signUp = await page.request.post(`${api}/auth/register`, { data: { email, password } })
  expect(signUp.ok()).toBe(true)

  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/login')
  await page.locator('#login-email').fill(email)
  await page.locator('#login-password').fill(password)
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.waitForURL(/\/(onboarding|today)/, { timeout: 20000 })
  await page.goto('/today')

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: 'Delete account' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your account?' })
  await expect(dialog).toBeVisible()
  await page.waitForTimeout(500) // the menu's own history entry has to go first
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/today/)

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: 'Delete account' }).click()
  await expect(dialog).toContainText('is deleted, with all its items and activity')

  await dialog.getByLabel('Your password').fill('WrongPass1')
  await dialog.getByRole('button', { name: 'Delete account' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('That password is not right.')

  await dialog.getByLabel('Your password').fill(password)
  await dialog.getByRole('button', { name: 'Delete account' }).click()
  await expect(page).toHaveURL(/\/login/, { timeout: 20000 })

  await page.locator('#login-email').fill(email)
  await page.locator('#login-password').fill(password)
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.getByText('Invalid email or password.')).toBeVisible()
})
