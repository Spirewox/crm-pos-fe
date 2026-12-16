import { expect, test, type Page, type Request } from '@playwright/test';

test.use({ channel: 'chrome' });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const sale = {
  id: 'sale-review-1', deviceId: 'device-test', storeId: 'hub-test', hubId: 'hub-test', cashierId: 'cashier-test', cashierName: 'Cashier',
  customerName: 'Ada', lines: [{ productId: 'product-test', name: 'Rice SKU', sku: 'RICE', unit: 'Units', qty: 1, unitPrice: 10000, discount: 0, lineTotal: 10000 }],
  subtotal: 10000, discount: 0, total: 10000, payments: [], change: 0, status: 'payment_review', createdAt: '2026-12-16T09:00:00.000Z', syncState: 'synced',
};
type Row = Record<string, unknown>;

/** Text fields of a multipart body, plus whether a photo part was sent. */
function multipart(request: Request) {
  const body = request.postDataBuffer()?.toString('latin1') || '';
  const fields: Record<string, string> = {};
  for (const match of body.matchAll(/name="([^"]+)"(?:; filename="[^"]*")?\r\n(?:Content-Type: [^\r]+\r\n)?\r\n([\s\S]*?)\r\n--/g)) fields[match[1]] = match[2];
  return { fields, hasPhoto: /name="photo"; filename=/.test(body), contentType: request.headers()['content-type'] || '' };
}

async function prepare(page: Page, { moniepoint = false, initial = null as Row | null, failFirstReview = false } = {}) {
  let row: Row | null = initial;
  const reviews: ReturnType<typeof multipart>[] = [];
  const confirmations: Row[] = [];
  let reviewCalls = 0;
  const reviewed = (submission: Row) => ({
    ...row, status: 'payment_review', canSubmitForReview: false, canConfirmReceived: false, receipt: sale,
    paymentReview: { state: 'waiting', error: null, submissions: [...((row?.paymentReview as { submissions?: Row[] })?.submissions || []), submission] },
  });
  await page.route('**/pos/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    let body: unknown = { data: [] }, status = 200;
    if (path.endsWith('/devices/status')) body = { registered: true, passkey: false };
    else if (path.endsWith('/catalog')) body = { data: [{ id: 'product-test', name: 'Rice SKU', sku: 'RICE', category: 'Grains', unit: 'Units', price: 10000, stock: 10, trackStock: true, isActive: true }] };
    else if (path.endsWith('/sales/quote')) body = { subtotal: 10000, total: 10000, discount: 0, tax: 0 };
    else if (path.endsWith('/checkouts/options')) body = { methods: [{ id: 'manual', available: true }, { id: 'moniepoint', available: moniepoint }] };
    else if (path.endsWith('/customers')) body = { data: [{ id: 'existing-customer', name: 'Existing Customer' }] };
    else if (path.endsWith('/checkouts') && request.method() === 'POST') {
      row = { id: 'checkout-test', clientSaleId: 'sale-review-1', kind: 'sale', customerId: 'existing-customer', customerName: 'Ada', status: 'awaiting',
        paymentMode: 'full_payment', totalKobo: 10000, dueKobo: 10000, creditKobo: 0, receipt: null, attempts: [], canConfirmReceived: true,
        canSubmitForReview: true, paymentReview: null, reviewReason: null, createdAt: new Date().toISOString() };
      body = row;
    } else if (path.endsWith('/payment-review')) {
      const sent = multipart(request); reviews.push(sent);
      if (failFirstReview && ++reviewCalls === 1) { status = 503; body = { message: 'Payment review is unavailable. Retry.' }; }
      else {
        row = reviewed({ id: `submission-${reviews.length}`, method: sent.fields.method, amountKobo: Number(sent.fields.amountKobo), reference: sent.fields.reference || null,
          note: sent.fields.note || null, hasPhoto: sent.hasPhoto, submittedAt: '2026-12-16T09:05:00.000Z', submittedByName: 'Cashier' });
        body = row;
      }
    } else if (path.endsWith('/payment-attempts')) {
      row = { ...row, attempts: [{ id: 'attempt-1', clientAttemptId: 'a', reference: 'MP-1', provider: 'moniepoint', method: 'any', status: 'pending',
        amountKobo: 10000, payableKobo: 10000, feeKobo: null, reviewReason: null, instructions: null, createdAt: new Date().toISOString() }] };
      body = row;
    } else if (path.endsWith('/confirm-received')) {
      confirmations.push(request.postDataJSON()); row = { ...row, status: 'completed', canConfirmReceived: false }; body = row;
    } else if (path.endsWith('/checkouts/checkout-test')) body = row;
    else if (path.endsWith('/checkouts') && url.searchParams.get('paymentReview') === 'open') body = { data: row?.status === 'payment_review' ? [row] : [] };
    else if (path.endsWith('/checkouts')) body = { data: [], nextCursor: null };
    else if (path.endsWith('/transactions')) body = { data: [], nextCursor: null };
    else if (path.endsWith('/staff')) body = { data: [{ id: 'cashier-test', name: 'Cashier', role: 'cashier', isActive: true }] };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/login');
  await expect(page.getByPlaceholder('Username')).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('fudfarmer-pos', 4); r.onsuccess = () => resolve(r.result); });
    const tx = db.transaction(['settings', 'cashiers', 'shifts'], 'readwrite');
    tx.objectStore('settings').put({ id: 'store', deviceId: 'device-test', deviceLabel: 'Till 1', hubId: 'hub-test', storeId: 'hub-test', storeName: 'Lagos Store', storeType: 'Owned', currency: 'NGN', setupComplete: true });
    tx.objectStore('cashiers').put({ id: 'cashier-test', name: 'Cashier', role: 'cashier', isActive: true });
    tx.objectStore('shifts').put({ id: 'shift-test', deviceId: 'device-test', hubId: 'hub-test', cashierId: 'cashier-test', cashierName: 'Cashier', status: 'open', openedAt: new Date().toISOString(), openingFloat: 0 });
    await new Promise<void>(resolve => { tx.oncomplete = () => resolve(); }); db.close();
    sessionStorage.setItem('pos.cashierId', 'cashier-test'); sessionStorage.setItem('pos.pinJwt', 'test-token');
  });
  await page.reload(); await page.waitForURL('**/sell');
  return { reviews, confirmations, getRow: () => row };
}

async function openCheckout(page: Page) {
  await page.getByRole('button', { name: /Rice SKU/ }).click();
  await page.getByRole('button', { name: /Continue/ }).click();
  await page.getByRole('button', { name: 'Existing Customer', exact: true }).click();
  const checkout = page.getByRole('dialog', { name: 'Customer checkout' });
  await expect(checkout).toBeVisible();
  return checkout;
}

test('sends a transfer for payment review with a reference and a photo, then shows the provisional receipt', async ({ page }) => {
  const state = await prepare(page);
  const checkout = await openCheckout(page);
  await checkout.getByRole('button', { name: 'Confirm payment received', exact: true }).click();
  await checkout.getByLabel('Actual method').selectOption('Transfer');
  const form = checkout.getByRole('form', { name: 'Send for payment review' });
  await expect(form.getByText('₦100.00')).toBeVisible();
  const send = form.getByRole('button', { name: 'Send for payment review' });
  await expect(send).toBeDisabled();
  await form.getByLabel('Payment reference').fill('TRF-123');
  await expect(send).toBeEnabled();
  await form.getByLabel('Receipt photo').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: PNG });
  await expect(form.getByRole('img', { name: 'Receipt photo preview' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Retake photo' })).toBeVisible();
  await form.getByLabel('Note for the reviewer').fill('Customer showed the bank app');
  await send.click();

  await expect(checkout.getByText('Waiting for review', { exact: true })).toBeVisible();
  expect(state.reviews).toHaveLength(1);
  expect(state.reviews[0].contentType).toContain('multipart/form-data');
  expect(state.reviews[0].fields).toMatchObject({ method: 'Transfer', amountKobo: '10000', reference: 'TRF-123', note: 'Customer showed the bank app' });
  expect(state.reviews[0].fields.clientSubmissionId).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.reviews[0].hasPhoto).toBe(true);
  await expect(checkout.getByRole('button', { name: 'Cancel checkout' })).toHaveCount(0);
  await expect(checkout.getByRole('button', { name: 'Pay with Moniepoint' })).toHaveCount(0);
  await expect(checkout.getByText('Receipt photo attached')).toBeVisible();

  await checkout.getByRole('button', { name: 'Print provisional receipt' }).click();
  const receipt = page.getByRole('region', { name: 'Transaction receipt' });
  await expect(receipt.getByRole('note')).toContainText('PAYMENT UNDER REVIEW');
  await expect(receipt.getByText('PROVISIONAL RECEIPT', { exact: true })).toBeVisible();
  await receipt.getByRole('button', { name: 'Back to checkout' }).click();
  await expect(checkout).toBeVisible();
});

test('a photo alone is enough, and retrying a failed submission reuses its clientSubmissionId', async ({ page }) => {
  const state = await prepare(page, { failFirstReview: true });
  const checkout = await openCheckout(page);
  await checkout.getByRole('button', { name: 'Confirm payment received', exact: true }).click();
  await checkout.getByLabel('Actual method').selectOption('Card');
  const form = checkout.getByRole('form', { name: 'Send for payment review' });
  await form.getByLabel('Receipt photo').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: PNG });
  await form.getByRole('button', { name: 'Send for payment review' }).click();
  await expect(page.getByText('Payment review is unavailable. Retry.')).toBeVisible();
  await form.getByRole('button', { name: 'Send for payment review' }).click();
  await expect(checkout.getByText('Waiting for review', { exact: true })).toBeVisible();
  expect(state.reviews).toHaveLength(2);
  expect(state.reviews[1].fields.clientSubmissionId).toBe(state.reviews[0].fields.clientSubmissionId);
  expect(state.reviews[1].fields.method).toBe('Card');
  expect(state.reviews[1].fields.reference).toBeUndefined();
});

test('cash is still confirmed on the till straight away', async ({ page }) => {
  const state = await prepare(page);
  const checkout = await openCheckout(page);
  await checkout.getByRole('button', { name: 'Confirm payment received', exact: true }).click();
  await checkout.getByLabel('Actual method').selectOption('Cash');
  await checkout.getByLabel('Receiving account', { exact: true }).fill('Cash drawer');
  await checkout.getByLabel('Confirmation reason').fill('Counted notes');
  await checkout.getByRole('checkbox', { name: /I have counted/ }).check();
  await checkout.getByRole('button', { name: 'Confirm received payment', exact: true }).click();
  await expect(checkout.getByText(/Recorded/)).toBeVisible();
  expect(state.confirmations).toEqual([expect.objectContaining({ amountKobo: 10000, actualMethod: 'Cash', confirmed: true })]);
  expect(state.reviews).toHaveLength(0);
});

test('a rejected review shows the reason and can be submitted again from the rejection link', async ({ page }) => {
  const rejected = {
    id: 'checkout-test', clientSaleId: 'sale-review-1', kind: 'sale', customerId: 'existing-customer', customerName: 'Ada', status: 'payment_review',
    paymentMode: 'full_payment', totalKobo: 10000, dueKobo: 10000, creditKobo: 0, receipt: sale, attempts: [], canConfirmReceived: false, canSubmitForReview: true,
    reviewReason: null, createdAt: '2026-12-16T09:00:00.000Z',
    paymentReview: { state: 'rejected', error: null, submissions: [{ id: 'submission-0', method: 'Transfer', amountKobo: 10000, reference: 'WRONG-REF', hasPhoto: false,
      submittedAt: '2026-12-16T09:05:00.000Z', submittedByName: 'Cashier', decision: 'rejected', decisionReason: 'No money arrived with this reference',
      decidedAt: '2026-12-16T09:10:00.000Z', decidedByName: 'Reviewer' }] },
  };
  const state = await prepare(page, { initial: rejected });
  await expect(page.getByRole('button', { name: /Checkouts\s*1 waiting for review, 1 rejected/ })).toBeVisible();
  await page.goto('/history?review=sale-review-1');
  const checkout = page.getByRole('dialog', { name: 'Customer checkout' });
  await expect(checkout.getByText('Reason: No money arrived with this reference (Reviewer)')).toBeVisible();
  await expect(checkout.getByRole('button', { name: 'Cancel checkout' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Waiting for review' })).toContainText('Rejected');
  await checkout.getByRole('button', { name: 'Submit again' }).click();
  const form = checkout.getByRole('form', { name: 'Submit payment again' });
  await expect(form.getByLabel('Review payment method')).toHaveValue('Transfer');
  await form.getByLabel('Payment reference').fill('RIGHT-REF');
  await form.getByRole('button', { name: 'Send for payment review' }).click();
  await expect(checkout.getByText('Waiting for review', { exact: true })).toBeVisible();
  expect(state.reviews[0].fields).toMatchObject({ method: 'Transfer', reference: 'RIGHT-REF', amountKobo: '10000' });
  await expect(checkout.getByRole('region', { name: 'Review submissions' }).getByRole('article')).toHaveCount(2);
});

test('locks Moniepoint requests for five minutes with a countdown while the terminal may still be paid', async ({ page }) => {
  await prepare(page, { moniepoint: true });
  const checkout = await openCheckout(page);
  await checkout.getByRole('button', { name: 'Pay with Moniepoint' }).click();
  await expect(checkout.getByText(/Waiting for the customer to pay on the terminal · [45]:\d\d/)).toBeVisible();
  await expect(checkout.getByRole('button', { name: 'Pay with Moniepoint' })).toBeDisabled();
  const first = await checkout.getByText(/Waiting for the customer to pay/).textContent();
  await expect.poll(() => checkout.getByText(/Waiting for the customer to pay/).textContent(), { timeout: 4000 }).not.toBe(first);
});

test('warns about open payment reviews when closing the shift but still allows it', async ({ page }) => {
  await prepare(page);
  const checkout = await openCheckout(page);
  await checkout.getByRole('button', { name: 'Confirm payment received', exact: true }).click();
  await checkout.getByLabel('Actual method').selectOption('Other');
  await checkout.getByLabel('Payment reference').fill('POS-SLIP-9');
  await checkout.getByRole('button', { name: 'Send for payment review' }).click();
  await expect(checkout.getByText('Waiting for review', { exact: true })).toBeVisible();
  await checkout.getByRole('button', { name: 'Close checkout' }).click();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('button', { name: /Close my shift/ }).click();
  const warning = page.getByRole('alert', { name: 'Payments under review' });
  await expect(warning).toContainText('1 payment is still under review');
  await expect(warning).toContainText('#sale-review-1');
  await page.getByLabel('Counted cash').fill('0');
  await expect(page.getByRole('button', { name: 'Close shift' })).toBeEnabled();
});

test('a live rejection pops up with the reason and opens the sale', async ({ page, context }) => {
  test.skip(process.env.NEXT_PUBLIC_POS_LIVE_ENABLED !== 'true', 'Live till browser build must be enabled');
  const broadcast: Array<(item: object) => void> = [];
  await context.routeWebSocket('**/pos/live', ws => {
    ws.onMessage(raw => {
      if (JSON.parse(String(raw)).type !== 'authenticate') return;
      ws.send(JSON.stringify({ type: 'authenticated', transportReady: true }));
      ws.send(JSON.stringify({ type: 'notifications', items: [] }));
      broadcast.push(item => ws.send(JSON.stringify({ type: 'notification', item })));
    });
  });
  await prepare(page);
  await expect.poll(() => broadcast.length).toBeGreaterThan(0);
  broadcast[0]({ id: 'notice-1', kind: 'payment-review-rejected', title: 'Payment rejected', reference: 'sale-review-1',
    message: 'Wrong amount', createdAt: new Date().toISOString() });
  const alert = page.getByRole('alertdialog', { name: 'Payment rejected for sale sale-review-1' });
  await expect(alert).toContainText('Reason: Wrong amount');
  await alert.getByRole('button', { name: 'Open sale and resubmit' }).click();
  await expect(page).toHaveURL(/\/history\?review=sale-review-1/);
  broadcast[0]({ id: 'notice-2', kind: 'payment-review-cancelled', title: 'Sale cancelled', reference: 'sale-review-2',
    message: 'Customer returned the goods', createdAt: new Date().toISOString() });
  const cancelled = page.getByRole('alertdialog', { name: 'Sale sale-review-2 was cancelled' });
  await expect(cancelled).toContainText('Customer returned the goods');
  await cancelled.getByRole('button', { name: 'OK' }).click();
  await expect(cancelled).toHaveCount(0);
});
