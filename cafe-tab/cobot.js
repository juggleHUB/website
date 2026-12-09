import { CATEGORY, catalogProduct } from './pricing.js';

const API = 'https://api.cobot.me';
const MEMBER_FIELDS = 'name,company,confirmedAt,canceledAt,space,team';

export class CobotError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function today() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

function dateKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) ? value.slice(0, 10) : null;
}

function membership(resource, spaceId) {
  const { name, company, confirmedAt, canceledAt } = resource?.attributes ?? {};
  const relationships = resource?.relationships;
  const day = today();
  if (resource?.type !== 'memberships' || !resource.id || (typeof name !== 'string' || !name.trim())
    || relationships?.space?.data?.id !== spaceId || !dateKey(confirmedAt) || dateKey(confirmedAt) > day
    || (canceledAt !== null && (!dateKey(canceledAt) || dateKey(canceledAt) <= day))) return null;

  return {
    id: resource.id,
    name: name.trim(),
    company: typeof company === 'string' ? company.trim() : '',
    individual: !relationships.team || relationships.team.data === null,
  };
}

export function embeddedSession(config, doc = document, origin = location.origin) {
  const meta = name => doc.querySelector(`meta[name="navigation-link-${name}"]`)?.content;
  if (!meta('access-token') || meta('section') !== 'admin/manage') {
    throw new CobotError('Open Manage → Café in Cobot using your staff account.');
  }
  if (!config.spaceId || config.spaceId !== meta('space-id') || config.spaceOrigin !== origin) {
    throw new CobotError('This Café deployment belongs to a different Cobot space.');
  }
  return { token: meta('access-token'), spaceId: config.spaceId, origin };
}

async function validationDetail(response) {
  const payload = await response.json().catch(() => null);
  const errors = Array.isArray(payload?.errors) ? payload.errors : [];
  const detail = [
    ...errors.map(error => typeof error === 'string' ? error : error?.detail),
    payload?.message,
    typeof payload?.error === 'string' ? payload.error : null,
  ].find(value => typeof value === 'string' && value.trim());
  return detail ? ` ${detail.replace(/\s+/g, ' ').trim().slice(0, 160)}` : '';
}

export function cobotClient(session, zeroVatProductIds = [], timeout = 12000) {
  const { token, spaceId, origin } = session;
  const spacePath = `/spaces/${encodeURIComponent(spaceId)}`;
  const approvedZeroVat = new Set(zeroVatProductIds);
  let readAfter = 0;

  async function fetchCobot(url, options = {}, signal) {
    const deadline = AbortSignal.timeout(timeout);
    return fetch(url, {
      ...options,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { Authorization: `Bearer ${token}`, ...options.headers },
    });
  }

  async function read(url, signal) {
    if (Date.now() < readAfter) {
      throw new CobotError(`Cobot is limiting requests. Retry in ${Math.ceil((readAfter - Date.now()) / 1000)}s.`, 429);
    }
    const response = await fetchCobot(url, { headers: { Accept: 'application/vnd.api+json' } }, signal);
    if (response.status === 429) {
      const header = response.headers.get('Retry-After');
      const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
      readAfter = Date.now() + (Number.isFinite(delay) ? Math.max(1000, delay) : 5000);
      throw new CobotError(`Cobot is limiting requests. Retry in ${Math.ceil((readAfter - Date.now()) / 1000)}s.`, 429);
    }
    if (!response.ok) throw new CobotError('Cobot could not complete the request.', response.status);
    return response.json();
  }

  function endpoint(path, query) {
    const url = new URL(path, API);
    url.search = new URLSearchParams(query);
    return url;
  }

  async function collection(first, signal) {
    const data = [];
    const included = [];
    const visited = new Set();
    let url = first;
    while (url) {
      if (url.origin !== API || url.pathname !== first.pathname || visited.has(url.href)) {
        throw new CobotError('Cobot returned an invalid page link.');
      }
      visited.add(url.href);
      const page = await read(url, signal);
      if (!Array.isArray(page.data)) throw new CobotError('Cobot returned an invalid list.');
      data.push(...page.data);
      included.push(...(page.included ?? []));
      const next = page.links?.next;
      url = next ? new URL(typeof next === 'string' ? next : next.href, url) : null;
    }
    return { data, included };
  }

  return {
    async authorize() {
      const user = await read(endpoint('/user', { 'fields[users]': 'adminOf' }));
      if (!user.data?.relationships?.adminOf?.data?.some(space => space.type === 'spaces' && space.id === spaceId)) {
        throw new CobotError('This Café page requires staff access to the Cobot space.', 403);
      }
    },
    async search(query, signal) {
      const { data } = await collection(endpoint(`${spacePath}/memberships/search`, {
        'filter[query]': query, 'filter[fields]': 'name', 'fields[memberships]': MEMBER_FIELDS,
      }), signal);
      return [...new Map(data.map(resource => [resource.id, membership(resource, spaceId)])).values()].filter(Boolean);
    },
    async currentMember(id) {
      const { data } = await read(endpoint(`/memberships/${encodeURIComponent(id)}`, { 'fields[memberships]': MEMBER_FIELDS }));
      return data?.id === id ? membership(data, spaceId) : null;
    },
    async catalog() {
      const { data, included } = await collection(endpoint(`${spacePath}/products`, {
        include: 'category', 'fields[products]': 'name,pricing,category', 'page[size]': '100',
      }));
      const categories = new Set(included
        .filter(category => category.attributes?.name?.normalize('NFC') === CATEGORY)
        .map(category => `${category.type}:${category.id}`));
      const products = new Map();
      const unavailable = new Set();
      for (const resource of data) {
        const category = resource.relationships?.category?.data;
        if (!category || !categories.has(`${category.type}:${category.id}`)) continue;
        const product = catalogProduct(resource, approvedZeroVat);
        if (product) products.set(product.id, product);
        else unavailable.add(resource.attributes?.name || 'Unnamed product');
      }
      return { products, unavailable: [...unavailable] };
    },
    async charge(memberId, product, quantity) {
      if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new TypeError('Invalid order quantity.');
      const unconfirmed = { status: 'unconfirmed' };
      try {
        const response = await fetchCobot(new URL(`/api/memberships/${encodeURIComponent(memberId)}/charges`, origin), {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ description: product.name, amount: product.net, quantity: String(quantity), tax_rate: product.rate.text }),
        });
        if (response.status === 201) {
          const charge = await response.json();
          return typeof charge?.id === 'string' && charge.id.trim()
            ? { status: 'confirmed', chargeId: charge.id } : unconfirmed;
        }
        // Only explicit refusals are safe to retry. Unknown responses can follow a committed write.
        const reasons = {
          400: 'Cobot rejected the charge details.',
          401: 'The Cobot session expired. Reopen Manage → Café in Cobot.',
          403: 'Cobot denied permission to add charges. Ask the space admin to check your access.',
          404: 'Cobot could not find the member or the charge endpoint.',
          422: 'Cobot rejected the charge details. Ask the billing owner to check the product and membership.',
          429: 'Cobot is limiting requests. Wait before retrying.',
        };
        const reason = reasons[response.status];
        if (!reason) return unconfirmed;
        const detail = [400, 422].includes(response.status) ? await validationDetail(response) : '';
        return { status: 'rejected', code: response.status, reason: reason + detail };
      } catch {
        return unconfirmed;
      }
    },
  };
}

export function errorMessage(error, fallback) {
  if (error?.status === 401) return 'Your Cobot session expired. Reopen Manage → Café in Cobot.';
  if (error?.status === 403) return 'Cobot denied staff access. Ask the space admin to check your role, then reopen Manage → Café.';
  if (error?.status === 429) return error.message;
  return fallback;
}
