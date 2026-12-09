import { CobotError, cobotClient, embeddedSession, errorMessage } from './cobot.js';
import { memberPicker, node } from './member-picker.js';
import { lineGross, money, sameProduct } from './pricing.js';

const statusLabels = {
  untouched: 'Ready to add',
  confirmed: 'Added',
  rejected: 'Rejected',
  unconfirmed: 'Unconfirmed',
  reconciled: 'Found in Cobot',
  unavailable: 'Unavailable',
};

function mount(root, client) {
  root.insertAdjacentHTML('beforeend', `
    <p class="ct-feedback" role="status"></p>
    <div class="ct-layout">
      <div class="ct-work">
        <section class="ct-member" aria-labelledby="ct-member-label">
          <label id="ct-member-label" for="ct-member">Member</label>
          <div class="ct-search">
            <input id="ct-member" type="text" placeholder="Search by name" role="combobox"
              aria-expanded="false" aria-autocomplete="list" aria-controls="ct-matches"
              aria-describedby="ct-search-status" autocomplete="off" spellcheck="false">
            <ul id="ct-matches" role="listbox" aria-label="Matching members" hidden></ul>
          </div>
          <p id="ct-search-status" class="ct-muted ct-search-status" aria-live="polite"></p>
        </section>
        <section aria-labelledby="ct-menu-heading">
          <div class="ct-section-heading">
            <h2 id="ct-menu-heading">Café menu</h2>
            <button type="button" class="ct-secondary ct-refresh">Refresh menu</button>
          </div>
          <p class="ct-menu-status ct-muted" role="status"></p>
          <div class="ct-menu"></div>
        </section>
      </div>
      <section class="ct-order" aria-labelledby="ct-order-heading">
        <h2 id="ct-order-heading" tabindex="-1">Order</h2>
        <p class="ct-payer ct-muted"></p>
        <ul class="ct-lines" aria-label="Order items"></ul>
        <div class="ct-total"><span>Estimated total</span><strong aria-live="polite"></strong></div>
        <button type="button" class="ct-submit" disabled>Add to tab</button>
      </section>
    </div>`);

  const feedback = root.querySelector('.ct-feedback');
  const refresh = root.querySelector('.ct-refresh');
  const menu = root.querySelector('.ct-menu');
  const menuStatus = root.querySelector('.ct-menu-status');
  const orderHeading = root.querySelector('#ct-order-heading');
  const payer = root.querySelector('.ct-payer');
  const orderList = root.querySelector('.ct-lines');
  const total = root.querySelector('.ct-total strong');
  const submit = root.querySelector('.ct-submit');
  const tiles = new Map();
  const lines = new Map();
  let products = new Map();
  let member = null;
  let busy = false;
  let catalogReady = false;
  let expired = false;
  let editingMember = false;
  let catalogReview = false;

  const accepted = line => ['confirmed', 'reconciled'].includes(line.status);
  const writable = line => ['untouched', 'rejected'].includes(line.status);
  const has = status => [...lines.values()].some(line => line.status === status);
  const held = () => has('unconfirmed');
  const locked = () => held() || [...lines.values()].some(accepted);
  const sum = () => [...lines.values()].reduce((amount, line) => amount + lineGross(line.product, line.quantity), 0n);

  function announce(message, tone = 'info') {
    feedback.textContent = message;
    feedback.dataset.tone = tone;
  }

  function handleError(error) {
    if (error?.status === 401 || error?.status === 403) {
      expired = true;
      announce(errorMessage(error), 'error');
      render();
    }
  }

  const picker = memberPicker(root, client, {
    select(next) {
      if (locked()) return false;
      if (member && member.id !== next.id && lines.size) {
        if (!window.confirm('Change member and clear the current order?')) return false;
        lines.clear();
        catalogReview = false;
      }
      member = next;
      announce('');
      render();
      return true;
    },
    onEdit(editing) {
      editingMember = editing;
      updateControls();
    },
    onError: handleError,
  });

  function changeQuantity(product, delta) {
    if (busy || locked() || expired || !catalogReady) return;
    const quantity = (lines.get(product.id)?.quantity ?? 0) + delta;
    if (!Number.isSafeInteger(quantity) || quantity < 0) return;
    if (quantity) lines.set(product.id, { product, quantity, status: 'untouched' });
    else lines.delete(product.id);
    render();
  }

  function renderMenu() {
    tiles.clear();
    menu.replaceChildren();
    for (const product of products.values()) {
      const tile = node('div', 'ct-tile');
      const add = node('button', 'ct-add');
      add.type = 'button';
      add.setAttribute('aria-label', `Add ${product.name}, ${money(product.grossCents)}`);
      const title = node('span', 'ct-product-name', product.name);
      const price = node('span', 'ct-product-price', money(product.grossCents));
      const quantity = node('span', 'ct-quantity');
      quantity.setAttribute('aria-live', 'polite');
      add.append(title, price, quantity);
      add.addEventListener('click', () => changeQuantity(product, 1));
      const minus = node('button', 'ct-minus', '−');
      minus.type = 'button';
      minus.setAttribute('aria-label', `Remove one ${product.name}`);
      minus.addEventListener('click', () => {
        changeQuantity(product, -1);
        if (minus.hidden) add.focus();
      });
      tile.append(add, minus);
      menu.append(tile);
      tiles.set(product.id, { tile, add, minus, quantity });
    }
  }

  function updateControls() {
    const frozen = busy || expired || locked();
    picker.setDisabled(frozen);
    refresh.disabled = busy || expired;
    submit.disabled = busy || expired || editingMember || !catalogReady || !member || held()
      || ![...lines.values()].some(writable);
    submit.textContent = busy ? 'Please wait…' : !member ? 'Add to tab'
      : locked() ? `Add remaining items to ${member.name}’s tab` : `Add to ${member.name}’s tab`;
    for (const [id, { tile, add, minus, quantity }] of tiles) {
      const count = lines.get(id)?.quantity ?? 0;
      tile.classList.toggle('ct-selected', !!count);
      add.disabled = frozen || !catalogReady;
      minus.disabled = add.disabled;
      minus.hidden = !count;
      quantity.textContent = count ? String(count) : '+';
      quantity.setAttribute('aria-label', count ? `Quantity ${count}` : '');
    }
  }

  function reconcile(line, found) {
    const message = found
      ? 'Confirm you found this exact purchase in Cobot’s pending charges or on the issued invoice.'
      : 'Confirm you checked Cobot’s pending charges and issued invoices and verified this line was never added.';
    if (!window.confirm(message)) return;
    line.status = found ? 'reconciled' : 'rejected';
    line.reason = found ? '' : 'Verified absent in Cobot. Ready to retry.';
    if ([...lines.values()].every(accepted)) complete();
    else {
      announce(found ? 'This line was found in Cobot.' : 'This line can now be retried.', 'info');
      render();
      orderHeading.focus();
    }
  }

  function render() {
    payer.textContent = member ? [member.name, member.company].filter(Boolean).join(' · ') : 'Choose a member for this order.';
    total.textContent = money(sum());
    orderList.replaceChildren();
    if (!lines.size) orderList.append(node('li', 'ct-empty ct-muted', 'Tap a menu item to add it.'));
    for (const line of lines.values()) {
      const row = node('li', 'ct-line');
      const heading = node('div', 'ct-line-heading');
      heading.append(node('span', '', `${line.quantity} × ${line.product.name}`),
        node('strong', '', money(lineGross(line.product, line.quantity))));
      row.append(heading);
      if (line.status !== 'untouched' || locked()) {
        row.append(node('span', `ct-line-state ct-${line.status}`, statusLabels[line.status]));
      }
      if (line.reason) row.append(node('p', 'ct-line-detail', line.reason));
      if (line.status === 'unconfirmed') {
        const time = new Intl.DateTimeFormat('en-DE', {
          timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'medium',
        }).format(line.sentAt);
        row.append(node('p', 'ct-line-detail', `Attempted ${time} (Berlin time). Check Cobot’s pending charges or issued invoice before re-entering this line. If you cannot distinguish identical purchases, leave the line on hold.`));
        if (!busy) {
          const actions = node('div', 'ct-recovery');
          for (const [label, found] of [['Found in Cobot', true], ['Verified absent', false]]) {
            const button = node('button', 'ct-secondary', label);
            button.type = 'button';
            button.setAttribute('aria-label', `${label}: ${line.product.name}`);
            button.addEventListener('click', () => reconcile(line, found));
            actions.append(button);
          }
          row.append(actions);
        }
      }
      orderList.append(row);
    }
    if (!busy && locked() && !held() && [...lines.values()].some(line => !accepted(line))) {
      const row = node('li', 'ct-line');
      const close = node('button', 'ct-secondary', 'Close partial order');
      close.type = 'button';
      close.addEventListener('click', () => {
        if (window.confirm('Close this order? Added charges stay in Cobot. Any remaining items will be left unposted.')) {
          reset();
          announce('Partial order closed. Added charges remain in Cobot.', 'info');
        }
      });
      row.append(close);
      orderList.append(row);
    }
    updateControls();
  }

  function reset() {
    member = null;
    lines.clear();
    editingMember = false;
    catalogReview = false;
    busy = false;
    render();
    picker.setMember(null, true);
  }

  function complete() {
    const reconciled = has('reconciled');
    const message = reconciled
      ? `${money(sum())} reconciled for ${member.name}.`
      : `${money(sum())} added to ${member.name}’s tab.`;
    reset();
    announce(message, 'success');
  }

  async function refreshCatalog() {
    try {
      const fresh = await client.catalog();
      const changes = [];
      for (const [id, line] of lines) {
        if (accepted(line) || line.status === 'unconfirmed') continue;
        const current = fresh.products.get(id);
        if (!current) {
          if (line.status !== 'unavailable') changes.push(`${line.product.name} is no longer available.`);
          if (locked()) {
            line.status = 'unavailable';
            line.reason = 'This line was left unposted.';
          } else lines.delete(id);
        } else if (line.status === 'unavailable' || !sameProduct(line.product, current)) {
          const previous = line.product;
          const before = `${money(previous.grossCents)} each, ${previous.rate.text}% VAT`;
          const after = `${money(current.grossCents)} each, ${current.rate.text}% VAT`;
          changes.push(`${previous.name} updated (${before} → ${after}).`);
          lines.set(id, { product: current, quantity: line.quantity, status: 'untouched' });
        }
      }
      products = fresh.products;
      catalogReady = true;
      const notices = [];
      if (!products.size) notices.push('No sellable products are in the Café category.');
      if (fresh.unavailable.length) notices.push(`Ask the billing owner to check pricing for ${fresh.unavailable.join(', ')}.`);
      menuStatus.textContent = notices.join(' ');
      if (changes.length) {
        catalogReview = true;
        announce(`${changes.join(' ')} Review the updated order before submitting.`, 'warning');
      }
      renderMenu();
      return changes.length === 0;
    } catch (error) {
      catalogReady = false;
      menuStatus.textContent = 'Menu unavailable. Refresh the menu before submitting.';
      announce(errorMessage(error, 'Cobot’s Café menu could not be checked. Your order is still here.'), 'error');
      handleError(error);
      return false;
    }
  }

  async function loadMenu() {
    if (busy || expired) return;
    busy = true;
    menuStatus.textContent = 'Loading menu…';
    render();
    try {
      await refreshCatalog();
    } finally {
      busy = false;
      render();
    }
  }

  function reportIneligible() {
    if (!locked()) {
      member = null;
      editingMember = false;
      picker.setMember(null);
    }
    announce(locked()
      ? 'This membership can no longer be charged here. Resolve the remaining items with the billing owner.'
      : 'This membership is no longer eligible for an individual charge. Choose a current member or check with the billing owner.', 'error');
  }

  async function sendOrder() {
    if (submit.disabled) return;
    busy = true;
    const payerId = member.id;
    if (!catalogReview) announce('');
    render();
    try {
      await client.authorize();
      let current;
      try {
        current = await client.currentMember(payerId);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      if (!current?.individual) {
        reportIneligible();
        return;
      }
      if (member.name !== current.name || member.company !== current.company) {
        member = current;
        picker.setMember(current);
        announce('The member details changed in Cobot. Review the member before submitting.', 'warning');
        return;
      }
      if (!await refreshCatalog()) return;
      catalogReview = false;
      for (const line of lines.values()) {
        if (!writable(line)) continue;
        line.sentAt = new Date();
        const result = await client.charge(payerId, line.product, line.quantity);
        Object.assign(line, { reason: '', ...result });
        render();
        if (line.status === 'confirmed') continue;
        expired ||= result.code === 401 || result.code === 403;
        announce(line.status === 'unconfirmed'
          ? 'Cobot did not confirm a charge. Check Cobot before retrying.'
          : 'Cobot rejected a line. Review the order before retrying.', 'error');
        return;
      }
      if ([...lines.values()].every(accepted)) complete();
      else announce('Some items are unavailable. Review the partial order.', 'warning');
    } catch (error) {
      announce(errorMessage(error, 'Cobot could not verify the membership. Your order is still here.'), 'error');
      handleError(error);
    } finally {
      if (busy) {
        busy = false;
        render();
        if (!member && !expired) picker.setMember(null, true);
        else if (lines.size) orderHeading.focus();
      }
    }
  }

  window.addEventListener('beforeunload', event => {
    if ((busy && [...lines.values()].some(line => line.sentAt)) || locked()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  refresh.addEventListener('click', loadMenu);
  submit.addEventListener('click', sendOrder);
  render();
  loadMenu().then(() => { if (!expired) picker.setMember(null, true); });
}

async function start() {
  if (document.getElementById('jugglehub-cafe-tab')) return;
  const root = node('section');
  root.id = 'jugglehub-cafe-tab';
  root.lang = 'en';
  root.append(node('h1', 'ct-title', 'Café tab'));
  const message = node('p', 'ct-startup', 'Checking Cobot staff access…');
  message.setAttribute('role', 'status');
  root.append(message);
  const target = document.querySelector('[data-cafe-tab-mount], main, [role="main"], #content') ?? document.body;
  target.append(root);
  try {
    const session = embeddedSession(CAFE_CONFIG);
    const client = cobotClient(session, CAFE_CONFIG.zeroVatProductIds, CAFE_CONFIG.timeout);
    await client.authorize();
    message.remove();
    mount(root, client);
  } catch (error) {
    const fallback = error instanceof CobotError && !error.status ? error.message
      : 'Cobot staff access could not be verified. Reopen Manage → Café in Cobot.';
    message.textContent = errorMessage(error, fallback);
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
