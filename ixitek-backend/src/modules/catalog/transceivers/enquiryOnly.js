// transceivers/enquiryOnly.js — rules for products that are published while
// values are still open: their placeholder part number is never shown, and
// they are never sold online or shown with a price.
const { queryText } = require("../../../core/db.js");
const { PLACEHOLDER_PREFIX } = require("./parse.js");

/** Part number for customers: null until a real one is assigned. */
const publicSku = (sku) => (String(sku || "").startsWith(PLACEHOLDER_PREFIX) ? null : sku);

/** Ids (from the given list) that still have a value to confirm. Published ones are available on enquiry only. */
async function enquiryOnlyIds(ids, conn = null) {
  if (!ids.length) return new Set();
  const rows = await queryText("SELECT DISTINCT product_id FROM product_confirmations WHERE status = 'pending' AND blocks_publish = 1 AND product_id IN (?)", [ids.map(Number)], conn);
  return new Set(rows.map((r) => Number(r.product_id)));
}

module.exports = { publicSku, enquiryOnlyIds };
