import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildCafeTab } from '../../scripts/build-cafe-tab.mjs';
import { fakeCobot, origin, products, spaceId } from './fake-cobot.js';

const cappuccino = { description: 'Cappuccino', amount: '2.55', quantity: '2', tax_rate: '19' };
const cookie = { description: 'Cookie', amount: '2.15', quantity: '1', tax_rate: '7' };
const water = { description: 'Water', amount: '1.25', quantity: '1', tax_rate: '0' };
let directory;
let assets;
let cafe;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'jugglehub-cafe-test-'));
  assets = await buildCafeTab(directory, { spaceId, spaceOrigin: origin, timeout: 1750 });
});

test.afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  cafe = await fakeCobot(page, directory, assets);
});

test.afterEach(() => {
  if (cafe) expect(cafe.leaks).toEqual([]);
});

const memberField = page => page.getByRole('combobox', { name: 'Member' });
const add = (page, name) => page.getByRole('button', { name: new RegExp(`^Add ${name},`) });
const checkout = page => page.locator('.ct-submit');
const receipt = page => page.getByRole('list', { name: 'Order items' });
const feedback = page => page.locator('.ct-feedback');

async function choose(page, query = 'Sam', result = /North Studio/) {
  await memberField(page).fill(query);
  await page.getByRole('option', { name: result }).click();
}

async function order(page, withWater = false) {
  await cafe.visit();
  await choose(page);
  await add(page, 'Cappuccino').click({ clickCount: 2 });
  await add(page, 'Cookie').click();
  if (withWater) await add(page, 'Water').click();
}

test('standalone, regular member, and mismatched deployment expose no directory', async ({ page }) => {
  await cafe.visit({ direct: true });
  await expect(page.getByText('Open Manage → Café in Cobot using your staff account.')).toBeVisible();
  expect(cafe.requests.some(({ url }) => url.startsWith('https://api.cobot.me/'))).toBe(false);
  await cafe.visit({ space: 'wrong-space' });
  await expect(page.getByText(/different Cobot space/)).toBeVisible();
  await cafe.visit({ section: 'members' });
  await expect(page.getByText(/using your staff account/)).toBeVisible();
  cafe.admin = false;
  await cafe.visit();
  await expect(page.getByText(/denied staff access/)).toBeVisible();
  await expect(memberField(page)).toHaveCount(0);
  expect(cafe.requests.filter(({ url }) => url.startsWith('https://api.cobot.me/')).map(({ url }) => new URL(url).pathname)).toEqual(['/user']);
  expect(cafe.charges).toEqual([]);
});

test('keyboard and touch-sized controls record mixed VAT, exact bodies, and one write per line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  cafe.splitSearch = true;
  await cafe.visit();
  await expect(memberField(page)).toBeFocused();
  await memberField(page).fill('Sam');
  await expect(page.getByRole('option', { name: /South Studio/ })).toBeVisible();
  await memberField(page).press('ArrowDown');
  await memberField(page).press('Enter');
  await expect(page.locator('.ct-payer')).toHaveText('Sam Sample · North Studio');
  await expect(add(page, 'Meeting room')).toHaveCount(0);
  await expect(add(page, 'Unknown VAT')).toHaveCount(0);
  await add(page, 'Cappuccino').press('Enter');
  await add(page, 'Cappuccino').click({ clickCount: 2 });
  await page.getByRole('button', { name: 'Remove one Cappuccino' }).press('Enter');
  await add(page, 'Cookie').click();
  await add(page, 'Water').click();
  await expect(receipt(page)).toContainText('2 × Cappuccino');
  await expect(receipt(page)).toContainText('6.07');
  await expect(page.locator('.ct-total')).toContainText('9.62');
  const pending = cafe.delay();
  cafe.nextCharges.push({ wait: pending });
  await checkout(page).evaluate(button => { button.click(); button.click(); });
  await expect(checkout(page)).toBeDisabled();
  await expect(memberField(page)).toBeDisabled();
  await expect.poll(() => cafe.charges.length).toBe(1);
  pending.release();
  await expect(feedback(page)).toContainText(/9\.62.*added to Sam Sample/);
  expect(cafe.charges).toEqual([cappuccino, cookie, water].map(body => ({ membershipId: 'sam-north', body })));
  await expect(memberField(page)).toBeFocused();
  await expect(memberField(page)).toHaveValue('');
  await expect(checkout(page)).toBeDisabled();
  await expect(receipt(page)).toContainText('Tap a menu item');
  const bodyWidth = await page.locator('body').evaluate(body => body.scrollWidth);
  expect(bodyWidth).toBeLessThanOrEqual(390);
});

test('stale searches are ignored and ambiguous or team members cannot be selected', async ({ page }) => {
  cafe.readDelay = { ...cafe.delay(), query: 'sam' };
  const old = page.waitForRequest(request => request.url().includes('filter%5Bquery%5D=Sam'));
  await cafe.visit();
  await memberField(page).fill('Sam');
  await old;
  await memberField(page).fill('Double');
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('option').first()).toHaveAttribute('aria-disabled', 'true');
  cafe.readDelay.release();
  await expect(page.getByRole('option', { name: /Sam Sample/ })).toHaveCount(0);
  await memberField(page).press('ArrowDown');
  await memberField(page).press('Enter');
  await expect(page.locator('.ct-payer')).toContainText('Choose a member');
  await memberField(page).fill('Taylor');
  await expect(page.getByRole('option', { name: /Team membership/ })).toHaveAttribute('aria-disabled', 'true');
});

test('member changes require confirmation and a canceled member leaves items available', async ({ page }) => {
  await order(page);
  page.once('dialog', dialog => dialog.dismiss());
  await choose(page, 'Alex', /Alex Fixture/);
  await expect(page.locator('.ct-payer')).toContainText('North Studio');
  await expect(receipt(page)).toContainText('2 × Cappuccino');
  cafe.users[0].attributes.canceledAt = '2021-01-01';
  await checkout(page).click();
  await expect(feedback(page)).toContainText('no longer eligible');
  await expect(memberField(page)).toBeFocused();
  await expect(receipt(page)).toContainText('2 × Cappuccino');
  expect(cafe.charges).toEqual([]);
  await choose(page, 'Alex', /Alex Fixture/);
  page.once('dialog', dialog => dialog.accept());
  await choose(page, 'Sam', /South Studio/);
  await expect(receipt(page)).toContainText('Tap a menu item');
  await expect(page.locator('.ct-payer')).toContainText('South Studio');
});

test('catalog revalidation removes items and reviews changed price and VAT before sending', async ({ page }) => {
  await order(page);
  const updated = products.cappuccino();
  updated.attributes.pricing.price = { net: '3.00', gross: '3.21', taxes: [{ rate: '7' }], currency: 'EUR' };
  const moved = products.cookie();
  moved.relationships.category.data.id = 'office';
  cafe.products = [updated, moved];
  await checkout(page).click();
  await expect(feedback(page)).toContainText('Cookie is no longer available.');
  await expect(feedback(page)).toContainText(/19% VAT.*7% VAT/);
  await expect(add(page, 'Cookie')).toHaveCount(0);
  await expect(receipt(page)).toContainText('6.42');
  expect(cafe.charges).toEqual([]);
  await checkout(page).click();
  await expect(feedback(page)).toContainText(/6\.42.*added/);
  expect(cafe.charges.map(charge => charge.body)).toEqual([{ ...cappuccino, amount: '3', tax_rate: '7' }]);
});

test('catalog outages hold the cart and Retry-After suppresses reads until it expires', async ({ page }) => {
  await order(page);
  const count = () => cafe.requests.filter(({ url }) => new URL(url).pathname.endsWith('/products')).length;
  cafe.nextCatalogStatus = 429;
  await checkout(page).click();
  await expect(feedback(page)).toContainText('Retry in 1s');
  const throttledCount = count();
  await expect(checkout(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Refresh menu' }).click();
  await expect(feedback(page)).toContainText('limiting requests');
  expect(count()).toBe(throttledCount);
  await expect(receipt(page)).toContainText('2 × Cappuccino');
  await expect.poll(async () => {
    await page.getByRole('button', { name: 'Refresh menu' }).click();
    return count();
  }).toBe(throttledCount + 1);
  await expect(checkout(page)).toBeEnabled();
  expect(cafe.charges).toEqual([]);
});

test('partial rejection stops the sequence and retry skips every confirmed line', async ({ page }) => {
  await order(page, true);
  cafe.nextCharges.push({}, { status: 422, body: { errors: ['The billing plan is paused.'] } });
  await checkout(page).click();
  await expect(receipt(page)).toContainText('Rejected');
  await expect(receipt(page)).toContainText('The billing plan is paused.');
  await expect(receipt(page)).toContainText('Ready to add');
  await expect(memberField(page)).toBeDisabled();
  expect(cafe.charges.map(charge => charge.body)).toEqual([cappuccino, cookie]);
  await checkout(page).click();
  await expect(feedback(page)).toContainText('added to Sam Sample');
  expect(cafe.charges.map(charge => charge.body)).toEqual([cappuccino, cookie, cookie, water]);
});

test('write timeout is held until staff verify absence, then only missing lines are sent', async ({ page }) => {
  await order(page, true);
  const pending = cafe.delay();
  cafe.nextCharges.push({}, { wait: pending });
  await checkout(page).click();
  await expect(feedback(page)).toContainText('did not confirm a charge');
  await expect(receipt(page)).toContainText('Attempted');
  await expect(checkout(page)).toBeDisabled();
  expect(cafe.charges.map(charge => charge.body)).toEqual([cappuccino, cookie]);
  pending.release();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Verified absent: Cookie' }).click();
  await checkout(page).click();
  await expect(feedback(page)).toContainText('added to Sam Sample');
  expect(cafe.charges.map(charge => charge.body)).toEqual([cappuccino, cookie, cookie, water]);
});

for (const [label, outcome] of [
  ['server error', { status: 500 }],
  ['unusable success', { body: { id: '' } }],
  ['interrupted connection', { closed: true }],
]) {
  test(`${label} is held and a line found in Cobot is never repeated`, async ({ page }) => {
    await order(page);
    cafe.nextCharges.push({}, outcome);
    await checkout(page).click();
    await expect(feedback(page)).toContainText('did not confirm a charge');
    await expect(checkout(page)).toBeDisabled();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Found in Cobot: Cookie' }).click();
    await expect(feedback(page)).toContainText(/8\.37.*reconciled for Sam Sample/);
    expect(cafe.charges.map(charge => charge.body)).toEqual([cappuccino, cookie]);
  });
}

for (const status of [401, 403]) {
  test(`session expiry or revoked access (${status}) prevents writes and preserves the cart`, async ({ page }) => {
    await order(page);
    cafe.authStatus = status;
    await checkout(page).click();
    await expect(feedback(page)).toContainText(/reopen Manage → Café/i);
    await expect(checkout(page)).toBeDisabled();
    await expect(receipt(page)).toContainText('2 × Cappuccino');
    expect(cafe.charges).toEqual([]);
  });
}

test('the Cobot catalog supplies zero VAT only for a consistent untaxed price', async ({ page }) => {
  cafe.products.push(products.untaxed(), products.inconsistent());
  await cafe.visit();
  await choose(page);
  await expect(page.locator('.ct-menu-status')).toContainText('Unknown VAT');
  await expect(page.locator('.ct-menu-status')).toContainText('Inconsistent VAT');
  await expect(add(page, 'Unknown VAT')).toHaveCount(0);
  await expect(add(page, 'Inconsistent VAT')).toHaveCount(0);
  await add(page, 'Untaxed water').click();
  await checkout(page).click();
  await expect(feedback(page)).toContainText(/1\.25.*added/);
  expect(cafe.charges.map(charge => charge.body)).toEqual([{ ...water, description: 'Untaxed water' }]);
});

test('reload during a write starts with an empty cart and does not send the sale again', async ({ page }) => {
  await order(page);
  const pending = cafe.delay();
  cafe.nextCharges.push({ wait: pending });
  await checkout(page).click();
  await expect.poll(() => cafe.charges.length).toBe(1);
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  pending.release();
  await expect(memberField(page)).toBeFocused();
  await expect(receipt(page)).toContainText('Tap a menu item');
  await expect(checkout(page)).toBeDisabled();
  expect(cafe.charges.map(charge => charge.body)).toEqual([cappuccino]);
});

test('the mobile member picker and menu work by touch', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 720 } });
  try {
    const phone = await context.newPage();
    const mobile = await fakeCobot(phone, directory, assets);
    await mobile.visit();
    await memberField(phone).fill('Alex');
    await phone.getByRole('option', { name: /Alex Fixture/ }).tap();
    await add(phone, 'Cookie').tap();
    await expect(receipt(phone)).toContainText('1 × Cookie');
    const total = await phone.locator('.ct-total').boundingBox();
    expect(total.y + total.height).toBeLessThanOrEqual(720);
    expect(mobile.leaks).toEqual([]);
  } finally {
    await context.close();
  }
});
