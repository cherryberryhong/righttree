import { expect, test } from '@playwright/test';

test('the app responds', async ({ request }) => {
  const response = await request.get('/');
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('ready');
});
