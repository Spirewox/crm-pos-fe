import { expect, test, type Page } from '@playwright/test';

test.use({ channel: 'chrome' });

/** A signed-in cashier with one product, against a mocked POS API that knows one manager and one cashier. */
async function prepare(page: Page) {
  const supervisorChecks: Array<{ body: Record<string, unknown>; auth: string | null }> = [];
  await page.route('**/pos/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/supervisor')) {
      const body = request.postDataJSON();
      supervisorChecks.push({ body, auth: await request.headerValue('authorization') });
      const people: Record<string, { id: string; name: string; role: string; permissions: string[] }> = {
        'ada.manager': { id: 'manager-1', name: 'Ada Manager', role: 'manager', permissions: ['discount.approve', 'refund.approve'] },
        'tolu.cashier': { id: 'cashier-2', name: 'Tolu Cashier', role: 'cashier', permissions: [] },
      };
      const person = body.pin === '4826' ? people[String(body.username)] : undefined;
      if (!person) return route.fulfill({ status: 401, json: { message: 'Invalid PIN' } });
      return route.fulfill({ json: {
        approver: { id: person.id, name: person.name, role: person.role }, hubId: 'hub-test',
        permissions: person.permissions, canApproveDiscount: person.permissions.includes('discount.approve'),
      } });
    }
    let body: unknown = { data: [] };
    if (path.endsWith('/devices/status')) body = { registered: true, passkey: false };
    else if (path.endsWith('/catalog')) body = { data: [{ id: 'product-test', name: 'Rice SKU', sku: 'RICE', category: 'Grains', unit: 'Units', price: 10000, stock: 10, trackStock: true, isActive: true }] };
    else if (path.endsWith('/sales/quote')) body = { subtotal: 10000, total: 8500, discount: 1500, tax: 0 };
    else if (path.endsWith('/checkouts/options')) body = { enabled: true, methods: [{ id: 'manual', available: true }] };
    else if (path.endsWith('/customers')) body = { data: [{ id: 'existing-customer', name: 'Existing Customer' }] };
    else if (path.endsWith('/checkouts')) body = { data: [], nextCursor: null };
    else if (path.endsWith('/staff')) body = { data: [{ id: 'cashier-test', name: 'Cashier', role: 'cashier', isActive: true }] };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/login');
  await expect(page.getByPlaceholder('Username')).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('fudfarmer-pos', 4); r.onsuccess = () => resolve(r.result); });
    const tx = db.transaction(['settings', 'cashiers', 'shifts'], 'readwrite');
    tx.objectStore('settings').put({ id: 'store', deviceId: 'device-test', deviceLabel: 'Till 1', hubId: 'hub-test', storeId: 'hub-test', storeName: 'Lagos Store', storeType: 'Owned', currency: 'NGN', setupComplete: true, maxDiscountPct: 50, discountApprovalThresholdPct: 10 });
    tx.objectStore('cashiers').put({ id: 'cashier-test', name: 'Cashier', role: 'cashier', isActive: true });
    tx.objectStore('shifts').put({ id: 'shift-test', deviceId: 'device-test', hubId: 'hub-test', cashierId: 'cashier-test', cashierName: 'Cashier', status: 'open', openedAt: new Date().toISOString(), openingFloat: 0 });
    await new Promise<void>(resolve => { tx.oncomplete = () => resolve(); }); db.close();
    sessionStorage.setItem('pos.cashierId', 'cashier-test'); sessionStorage.setItem('pos.pinJwt', 'test-token');
  });
  await page.reload(); await page.waitForURL('**/sell');
  await page.getByRole('button', { name: /Rice SKU/ }).click();
  await page.getByRole('button', { name: '+ Cart discount' }).click();
  await page.getByRole('button', { name: '15%', exact: true }).click();
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByRole('button', { name: /Continue/ }).click();
  await page.getByRole('button', { name: 'Existing Customer', exact: true }).click();
  const gate = page.locator('.modal-shell').filter({ has: page.getByRole('heading', { name: 'Approve discount' }) });
  await expect(gate).toBeVisible();
  return { gate, supervisorChecks };
}

async function authorise(gate: ReturnType<Page['locator']>, username: string, pin: string) {
  await gate.getByPlaceholder('Supervisor username').fill(username);
  for (const digit of pin) await gate.getByRole('button', { name: digit, exact: true }).click();
  await gate.getByRole('button', { name: 'Authorise' }).click();
}

test('a manager approves a 15% cart discount with their username and PIN', async ({ page }) => {
  const { gate, supervisorChecks } = await prepare(page);
  await authorise(gate, 'ada.manager', '4826');
  await expect(page.getByRole('dialog', { name: 'Customer checkout' })).toBeVisible();
  await expect(page.getByText('Discount authorised by Ada Manager')).toBeVisible();
  expect(supervisorChecks).toEqual([{ body: { username: 'ada.manager', pin: '4826' }, auth: 'Bearer test-token' }]);
});

test('a cashier PIN and a wrong PIN cannot approve the discount', async ({ page }) => {
  const { gate } = await prepare(page);
  await authorise(gate, 'tolu.cashier', '4826');
  await expect(page.getByText('Tolu Cashier cannot approve discounts')).toBeVisible();
  await expect(gate).toBeVisible();
  await authorise(gate, 'ada.manager', '1111');
  await expect(page.getByText('Invalid PIN')).toBeVisible();
  await expect(gate).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Customer checkout' })).toHaveCount(0);
});
