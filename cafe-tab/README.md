# Cobot Café tab

The checkout runs under **Manage → Café** in Cobot. It loads the **Café** category from Products & Services and creates pending, itemized charges for an individual membership using the current staff session. Cobot handles invoicing and collection.

## Local checks

With Node.js 22 installed, run:

```sh
npm ci
npx playwright install chromium
npm run test:cafe
```

The browser tests bundle the same app with synthetic space configuration into a temporary directory. They intercept all requests using the fake Cobot API and fail on unexpected requests. The browser has an unreachable proxy as an additional barrier to network access. The fake, sample members, and sample charges are excluded from the deployable assets.

The suite covers signed-out and regular-member access, deployment mismatch, stale searches, duplicate names, team membership, member switching, mixed VAT, exact charge requests, catalog changes, throttling, duplicate clicks, role revocation, partial rejection, and interrupted or ambiguous writes. The mixed-VAT fixture is two Cappuccinos at €2.55 net and 19% VAT, a Cookie at €2.15 net and 7% VAT, and one zero-rated item at €1.25. It totals €8.50 net and €9.62 gross, with €6.07 for the two Cappuccinos.

## Build and host

Use a separate Netlify site for each Cobot space. For staging use the isolated trial. Before connecting either deployment, record its Netlify project and Cobot v2 space ID, plus the names of the space admin, café lead, billing owner, and implementer. Record the approved cash-register staff role with the staging test results.

Set these public build values on each site's Netlify build environment, or supply them to the local build command.

| Variable | Value |
| --- | --- |
| `CAFE_SPACE_ID` | Exact API v2 space ID from the Cobot navigation meta tag or the current user's `adminOf` relationship. |
| `CAFE_SPACE_ORIGIN` | Exact HTTPS origin where staff use the Cobot space, without a trailing slash. The app binds both this origin and the space ID before making requests. |
| `CAFE_ZERO_VAT_PRODUCT_IDS` | Optional comma-separated list of Café product IDs whose empty tax arrays the billing owner has approved as zero VAT for this space. Products with an explicit 0% tax rate work without this setting. |

Set the Netlify build command to `npm run build:cafe` and the publish directory to `dist/cafe-tab`. The output contains the classic JavaScript bundle, scoped CSS, a standalone signed-out page, and `assets.json` with the hashed asset filenames. Deploy a prebuilt folder manually if the Netlify project has no Git integration. Use the deployment permalink and the filenames from its `assets.json` when registering the assets. The embedded page needs public HTTPS access to those two static files. [Netlify deploy overview](https://docs.netlify.com/deploy/deploy-overview/)

```sh
CAFE_SPACE_ID='<v2-space-id>' \
CAFE_SPACE_ORIGIN='https://<isolated-subdomain>.cobot.me' \
npm run build:cafe
```

Use a dedicated **Café** category and approved EUR prices. The app requires one configured unit per item, a net price in cents, and a single explicit tax rate or an approved zero-VAT product ID. A product whose catalog gross price disagrees with its net price and VAT is unavailable in checkout. The app shows catalog gross unit prices and estimates the order total by rounding VAT per extended line.

## Register in Cobot

Use an OAuth access token for a space admin of the intended space. Keep the token in the account's secret-sharing mechanism and out of the build. Use `write_single_page_apps` and `write_navigation_links` for registration. Use separate SPA and navigation link records for staging and production.

Send the following JSON API payload to `POST https://api.cobot.me/single_page_apps` with a bearer token. Set both `Accept` and `Content-Type` to `application/vnd.api+json`. Keep the returned SPA ID.

```json
{
  "data": {
    "type": "singlePageApps",
    "attributes": {
      "name": "JuggleHUB Café tab",
      "js": [{ "url": "https://<deploy-permalink>/<hashed-js-filename>" }],
      "css": [{ "url": "https://<deploy-permalink>/<hashed-css-filename>" }]
    }
  }
}
```

Send the next payload to `POST https://api.cobot.me/navigation_links` using the same headers. Keep the link ID and open the returned `userUrl` as the intended staff user.

```json
{
  "data": {
    "type": "navigationLinks",
    "attributes": { "label": "Café", "section": "admin/manage" },
    "relationships": {
      "space": { "data": { "type": "spaces", "id": "<v2-space-id>" } },
      "singlePageApp": { "data": { "type": "singlePageApps", "id": "<spa-id>" } }
    }
  }
}
```

For updates, patch `/single_page_apps/<spa-id>` using the new asset URLs. For rollback, restore the previous URLs or remove the Café navigation link. Reconcile any interrupted orders before switching checkout routes. [Cobot SPA embedding](https://dev.cobot.me/page/embedding-add-ons-as-single-page-apps-spas) · [Cobot API v2](https://dev.cobot.me/api2)

The embedded session must be able to read the current user's `adminOf` relationship, search and recheck memberships, load products, and write legacy one-time charges with explicit quantity and VAT. The API documents `read_user`, `read_spaces` for including admin spaces, `read_memberships`, `read_products`, and `write_charges`. Confirm the actual embedded token and staff role in staging. If the role or embedded token cannot write via the legacy endpoint, capture the failing endpoint and HTTP status and validate the alternative authorization path before choosing a backend. [Cobot one-time charges](https://dev.cobot.me/api-docs/one-time-charges#create-charge)

## Verify the isolated deployment

1. Set up synthetic individual members with manual payment in the trial, including similar names and a regular-member login. Set a future recurring invoice date for the billing fixture. Configure the Café products with approved prices and VAT rates.
2. Open the public asset deployment signed out, then open the Cobot link as a regular member and as the intended staff role. Check that staff alone can search and post, and that the registered assets load in the Cobot document.
3. Post the mixed-VAT fixture through the embedded checkout. Check pending charges, **Preview Next Invoice**, and one generated test invoice for payer, product descriptions, quantities, net, VAT, and gross. Save the tested deployment, roles, and results with tokens and member records omitted. A missing preview line requires checking pending charges and invoice timing.
4. Rehearse the two tills side by side, a catalog refresh, and reconciliation after an interrupted checkout. Before entering an unconfirmed sale again, inspect pending charges or the issued invoice in Cobot. Hold ambiguous purchases until staff can distinguish them. Keep native **Charge/Credit** available for separate sales and for reconciled fallback entries.
5. The café lead and billing owner approve after reviewing the trial and rehearsing the December cutover. Reconcile already-posted, outstanding, and ambiguous items in Getränkeliste. Mark source entries settled after confirming their Cobot charges. Use Cobot's actual invoice generation time for the final transfer cutoff and review the first January invoices.

The application keeps the order and attempted charge results in page memory. After a reload, a closed tab, or a switch to native Charge/Credit, staff must reconcile interrupted orders directly in Cobot. The app can identify current individual memberships and exclude memberships with a documented team relationship. Confirm other payer arrangements and scheduled invoicing with the billing owner during the trial.
