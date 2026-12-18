import { expect, test } from '@playwright/test'

test('app loads under the /pdf-narrator/ base', async ({ page }) => {
  const failed: string[] = []
  page.on('requestfailed', (r) => failed.push(r.url()))
  page.on('response', (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`))

  await page.goto('/')
  expect(new URL(page.url()).pathname).toBe('/pdf-narrator/')
  await expect(page.getByRole('heading', { name: 'PDF Narrator' })).toBeVisible()
  expect(failed).toEqual([])
})
