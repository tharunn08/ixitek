# Optical transceiver catalogue

The transceiver catalogue uses the same product database, storefront, enquiry inbox and admin panel as the rest of the site. Products come from a CSV that staff upload in the admin panel. The CSV is not stored in this repository, because it stays a draft until its open values are confirmed.

## First load

1. Deploy. Migration `0014_transceivers.sql` runs automatically on start. It only adds tables and nullable columns, and a verified backup is taken first.
2. Open **Admin → Catalog → Transceivers** and choose the CSV. The page shows how many products are new, changed or invalid before anything is written.
3. Select **Import**. All products are created as drafts. Customers do not see them.
4. Select **Preview catalog** to see the full catalogue as signed-in staff.

The same import is available on the command line. It previews by default and writes only with `--apply`:

```bash
npm run import:transceivers --prefix ixitek-backend -- /path/to/file.csv
npm run import:transceivers --prefix ixitek-backend -- /path/to/file.csv --apply
```

## CSV format

Columns: `Range`, `Sub-range`, `Product name`, `Part number`, `Form factor`, `Data rate`, `Reach type`, `Fiber mode`, `Wavelength`, `Connector`, `Typical reach / length`, `Compatibility / coding`, `Price (INR / unit)`, `Availability`, `Status`.

- `Range` and `Sub-range` together identify a product. Keep them unchanged when you update a file, and the same product is updated.
- A value that contains `TBC` is stored as unconfirmed. Only staff see it.
- `-` means not applicable.
- A `Status` that starts with `CONFIRMED`, `APPROVED`, `READY` or `PUBLISH` signs the row off. Anything else keeps it a draft.
- If one row has an error, nothing in the file is imported.
- Products that are missing from a new file are reported and kept.

## Confirming and publishing

A draft can be published once its part number, every technical value marked TBC, the platform coding and the sign-off are confirmed. The server enforces this on every route.

- **With the CSV:** fill in the values, set `Status` to `CONFIRMED` and import the file again.
- **In the admin panel:** open the product and use **Values to confirm**.

Then select **Publish ready** on the Transceivers page, or set the product's status to active. An import never publishes anything. A range appears to customers with its first published product.

If a later file marks a published value as TBC again, that product goes back to draft. Values that staff confirmed in the admin panel are kept.

**Price and availability** may stay open. Customers then see "Request Pricing" and "Lead time on request". Enter a price in the product's Pricing panel (stored in USD, converted for display) and stock under Inventory. Products with a price use the normal cart.

## Where things are

| Part | File |
|---|---|
| CSV rules, filter groups, NVIDIA wording | `ixitek-backend/src/modules/catalog/transceivers/parse.js` |
| Import, confirmation, publishing | `ixitek-backend/src/modules/catalog/transceivers/service.js` |
| Admin API | `ixitek-backend/src/modules/catalog/transceivers/routes.js` |
| Staff preview API | `previewRouter` in `ixitek-backend/src/modules/catalog/publicRoutes.js` |
| Range cards, product cards, product page | `ixitek-frontend/src/components/catalog/transceivers/` |
| Product enquiry form | `ixitek-frontend/src/components/forms/ProductEnquiryForm.jsx` |
| Admin page | `ixitek-frontend/src/pages/admin/catalog/Transceivers.jsx` |

## Tests

`npm test` covers the rules with invented products. To check every row of a real file as well, set `TRANSCEIVER_CSV`:

```bash
TRANSCEIVER_CSV=/path/to/file.csv npm test --prefix ixitek-backend
```

## Rollback

Deploy the previous version. The added tables and columns are ignored by older code, so the migration does not need to be reversed.
