import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';

export const spaceId = 'cafe-synthetic-space';
export const origin = 'https://cafe-workspace.test';
export const staticOrigin = 'https://cafe-assets.test';
const api = 'https://api.cobot.me';
const embeddedPath = '/admin/navigation_links/cafe-test';
const token = 'fake-embedded-staff-token';
const allowedHeaders = {
  'access-control-allow-origin': origin,
  'access-control-allow-headers': 'authorization,content-type',
  'access-control-expose-headers': 'retry-after',
};

function member(id, name, company, team = null) {
  return {
    id, type: 'memberships',
    attributes: { name, company, confirmedAt: '2020-01-01', canceledAt: null },
    relationships: {
      space: { data: { type: 'spaces', id: spaceId } },
      team: { data: team && { type: 'teams', id: team } },
    },
  };
}

function product(id, name, net, gross, rate, category = 'cafe', unit = 'person') {
  return {
    id, type: 'products',
    attributes: {
      name,
      pricing: {
        unit, quantity: '1.0',
        price: {
          net, gross, currency: 'EUR',
          taxes: rate === undefined ? undefined : rate === null ? [] : [{ name: 'VAT', rate }],
        },
      },
    },
    relationships: { category: { data: { type: 'productCategories', id: category } } },
  };
}

export const products = {
  cappuccino: () => product('cappuccino', 'Cappuccino', '2.55', '3.03', '19.0'),
  cookie: () => product('cookie', 'Cookie', '2.15', '2.30', '7'),
  water: () => product('water', 'Water', '1.25', '1.25', '0'),
  room: () => product('room', 'Meeting room', '10.00', '11.90', '19', 'office'),
  unknown: () => product('unknown', 'Unknown VAT', '1.25', '1.25', undefined),
  untaxed: () => product('untaxed', 'Untaxed water', '1.25', '1.25', null),
  inconsistent: () => product('inconsistent', 'Inconsistent VAT', '1.25', '1.50', null),
};

function deferred() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

export async function fakeCobot(page, directory, assets) {
  const cafe = {
    requests: [],
    charges: [],
    leaks: [],
    nextCharges: [],
    users: [
      member('sam-north', 'Sam Sample', 'North Studio'),
      member('sam-south', 'Sam Sample', 'South Studio'),
      member('alex', 'Alex Fixture', ''),
      member('team', 'Taylor Team', '', 'work-team'),
      member('duplicate-1', 'Double Sample', ''),
      member('duplicate-2', 'Double Sample', ''),
    ],
    products: [products.cappuccino(), products.cookie(), products.water(), products.room(), products.unknown()],
    authStatus: 200,
    admin: true,
    readDelay: null,
    identityDelay: null,
    memberDelay: null,
    nextCatalogStatus: 200,
    delay: deferred,
    async visit({ section = 'admin/manage', space = spaceId, direct = false } = {}) {
      cafe.section = section;
      cafe.space = space;
      return page.goto(direct ? staticOrigin : origin + embeddedPath);
    },
  };

  function json(route, body, status = 200, headers = {}) {
    return route.fulfill({ json: body, status, headers: { ...allowedHeaders, ...headers } });
  }

  await page.context().route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    cafe.requests.push({ method, url: url.href });
    if (url.origin === staticOrigin) {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (['index.html', assets.js, assets.css].includes(file)) {
        const contentType = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
        return route.fulfill({ body: await readFile(join(directory, file)), contentType });
      }
    }

    if (url.origin === origin && url.pathname === embeddedPath) {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
          <meta name="navigation-link-access-token" content="${token}">
          <meta name="navigation-link-space-id" content="${cafe.space}">
          <meta name="navigation-link-section" content="${cafe.section}">
          <link rel="stylesheet" href="${staticOrigin}/${assets.css}">
          <script defer src="${staticOrigin}/${assets.js}"></script><main></main>`,
      });
    }

    if (url.origin === api) {
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: allowedHeaders });
      expect(request.headers().authorization).toBe(`Bearer ${token}`);
      expect(request.headers().accept).toBe('application/vnd.api+json');
      expect(method).toBe('GET');
      if (url.pathname === '/user') {
        await cafe.identityDelay?.promise;
        return json(route, { data: { relationships: {
          adminOf: { data: cafe.admin ? [{ type: 'spaces', id: spaceId }] : [] },
        } } }, cafe.authStatus);
      }
      if (url.pathname === `/spaces/${spaceId}/memberships/search`) {
        expect(url.searchParams.get('filter[fields]')).toBe('name');
        expect(url.searchParams.get('fields[memberships]')).toBe('name,company,confirmedAt,canceledAt,space,team');
        const query = url.searchParams.get('filter[query]').toLowerCase();
        if (cafe.readDelay?.query === query) await cafe.readDelay.promise;
        const data = cafe.users.filter(user => user.attributes.name.toLowerCase().includes(query));
        if (cafe.splitSearch && data.length > 1 && !url.searchParams.has('page[number]')) {
          const next = new URL(url);
          next.searchParams.set('page[number]', '2');
          return json(route, { data: data.slice(0, 1), links: { next: next.pathname + next.search } });
        }
        return json(route, { data: url.searchParams.has('page[number]') ? data.slice(1) : data });
      }
      if (url.pathname.startsWith('/memberships/')) {
        await cafe.memberDelay?.promise;
        const data = cafe.users.find(user => url.pathname === `/memberships/${user.id}`);
        return json(route, { data }, data ? 200 : 404);
      }
      if (url.pathname === `/spaces/${spaceId}/products`) {
        expect(url.searchParams.get('include')).toBe('category');
        const status = cafe.nextCatalogStatus;
        cafe.nextCatalogStatus = 200;
        return json(route, { data: cafe.products, included: [
          { type: 'productCategories', id: 'cafe', attributes: { name: 'Café' } },
          { type: 'productCategories', id: 'office', attributes: { name: 'Office' } },
        ] }, status, { 'retry-after': '1' });
      }
    }

    const chargePath = /^\/api\/memberships\/([^/]+)\/charges$/.exec(url.pathname);
    if (url.origin === origin && method === 'POST' && chargePath) {
      expect(request.headers().authorization).toBe(`Bearer ${token}`);
      expect(request.headers()['content-type']).toBe('application/json');
      const body = request.postDataJSON();
      cafe.charges.push({ membershipId: chargePath[1], body });
      const outcome = cafe.nextCharges.shift();
      if (outcome?.closed) return route.abort('connectionclosed');
      await outcome?.wait?.promise;
      return json(route, outcome?.body ?? { id: `charge-${cafe.charges.length}` }, outcome?.status ?? 201);
    }

    cafe.leaks.push(`${method} ${url.origin}${url.pathname}`);
    return route.abort('blockedbyclient');
  });
  return cafe;
}
