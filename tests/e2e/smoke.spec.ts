import { expect, test } from '@playwright/test'

test('home redirects unauthenticated visitors to the localized login page', async ({ page }) => {
  await page.goto('/en')
  await expect(page).toHaveURL(/\/en\/login$/)
  await expect(page.getByRole('button', { name: /Google/i })).toBeVisible()
})
