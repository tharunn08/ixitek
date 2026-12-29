// transceivers/service.js — transceiver records in the database: import from
// the manager's CSV, staff confirmation of open values, and publishing.
//
//  • Import creates products as drafts and never publishes anything.
//  • Re-importing an updated file updates the same records; products missing
//    from the file are reported and kept.
//  • Values edited or confirmed by staff are never overwritten by an import.
//  • A product can only be published once every blocking value is confirmed,
//    or when staff approve it as enquiry-only (see publishEnquiryOnly).
const { query, queryText, one, tx, json } = require("../../../core/db.js");
const audit = require("../../../core/audit.js");
const { badRequest, notFound, conflict } = require("../../../core/errors.js");
const { parseCsv, filterValue, filterNumber, isTbc, SKU_RE, PLACEHOLDER_PREFIX } = require("./parse.js");

const ROOT_SLUG = "optical-transceivers";
const RANGE_KEY = "transceivers:";
const PUBLIC_STATUSES = ["active", "coming_soon", "discontinued", "end_of_sale", "end_of_life"];
/** Confirmations whose confirmed value is also a technical attribute of the product. */
const ATTRIBUTE_FIELDS = new Set(["form_factor", "data_rate", "reach_type", "fiber_mode", "wavelength", "connector", "length_label", "reach_distance"]);

const skuSearch = (sku) => String(sku).toUpperCase().replace(/[^A-Z0-9]/g, "");

// ── Import ──────────────────────────────────────────────────────────────

function readFile(buffer) {
  try {
    return parseCsv(buffer);
  } catch (err) {
    throw badRequest(`The transceiver file could not be read. ${err.message}`);
  }
}

async function loadExisting(conn = null) {
  const rows = await query(
    `SELECT d.product_id, d.source_key, d.source_hash, d.source_row, d.range_name, p.sku, p.name, p.status, p.deleted_at, p.search_keywords
       FROM product_transceiver_details d JOIN products p ON p.id = d.product_id`,
    {},
    conn
  );
  return new Map(rows.map((r) => [r.source_key, r]));
}

/** What an import of these rows would do. Read-only. */
async function plan(rows, conn = null) {
  const existing = await loadExisting(conn);
  const skus = rows.filter((r) => r.partNumber).map((r) => r.partNumber);
  const taken = skus.length ? new Map((await queryText("SELECT id, sku FROM products WHERE sku IN (?)", [skus], conn)).map((p) => [p.sku, Number(p.id)])) : new Map();
  const items = rows.map((r) => {
    const ex = existing.get(r.sourceKey);
    const errors = [...r.errors];
    if (r.partNumber) {
      if (ex && !ex.sku.startsWith(PLACEHOLDER_PREFIX) && ex.sku !== r.partNumber) errors.push(`Part number ${ex.sku} is already assigned to this product and cannot be replaced by an import`);
      const owner = taken.get(r.partNumber);
      if (owner && (!ex || owner !== Number(ex.product_id))) errors.push(`Part number ${r.partNumber} already belongs to another product`);
    }
    const action = errors.length ? "invalid" : !ex ? "create" : ex.source_hash === r.hash ? "unchanged" : "update";
    return { row: r, existing: ex || null, action, errors };
  });
  const inFile = new Set(rows.map((r) => r.sourceKey));
  return { items, missing: [...existing.values()].filter((e) => !inFile.has(e.source_key)) };
}

function summarise({ items, missing }) {
  const count = (a) => items.filter((i) => i.action === a).length;
  const ranges = new Map();
  for (const { row } of items) ranges.set(row.range, (ranges.get(row.range) || 0) + 1);
  return {
    total: items.length,
    create: count("create"),
    update: count("update"),
    unchanged: count("unchanged"),
    invalid: count("invalid"),
    ranges: [...ranges].map(([name, products]) => ({ name, products })),
    missingFromFile: missing.map((m) => m.name),
    errors: items.filter((i) => i.errors.length).map((i) => ({ row: i.row.rowNumber, name: i.row.name, errors: i.errors })),
    warnings: items.filter((i) => i.row.warnings.length).map((i) => ({ row: i.row.rowNumber, name: i.row.name, warnings: i.row.warnings })),
  };
}

async function preview(buffer) {
  return summarise(await plan(readFile(buffer)));
}

/** Import the file. All rows are applied in one transaction, or none are. */
async function importFile(buffer, { user = null, req = null } = {}) {
  const rows = readFile(buffer);
  return tx(async (conn) => {
    // Locking the root category serialises concurrent imports.
    const root = await one("SELECT id FROM categories WHERE slug = :s FOR UPDATE", { s: ROOT_SLUG }, conn);
    if (!root) throw conflict("The Optical Transceivers category is missing.");
    const p = await plan(rows, conn);
    const summary = summarise(p);
    if (summary.invalid) throw badRequest(`${summary.invalid} row(s) need to be corrected. Nothing was imported.`, summary.errors);

    const attrIds = new Map((await query("SELECT id, code FROM attributes", {}, conn)).map((a) => [a.code, Number(a.id)]));
    const ranges = new Map();
    let unpublished = 0;
    for (const { row, existing, action } of p.items) {
      const categoryId = await ensureRange(conn, Number(root.id), row.range, ranges);
      if (action === "unchanged") continue;
      const id = action === "create" ? await insertProduct(conn, row, categoryId) : await updateProduct(conn, row, existing);
      await saveAttributes(conn, id, row, attrIds);
      await saveConfirmations(conn, id, row, Boolean(existing && !existing.sku.startsWith(PLACEHOLDER_PREFIX)));
      if (action === "update" && PUBLIC_STATUSES.includes(existing.status) && (await blockers(id, conn)).length) {
        // A value went back to TBC: it must not stay on sale as if it were confirmed.
        await query("UPDATE products SET status = 'draft' WHERE id = :id", { id }, conn);
        unpublished++;
      }
    }
    const result = { ...summary, unpublished };
    await audit.record({ req, ...(req ? {} : { actorId: user ? user.id : null }), action: "transceivers.import", entityType: "category", entityId: root.id, after: { ...result, warnings: undefined } }, conn);
    return result;
  });
}

/** Each range is a sub-category. It stays hidden from customers until its first product is published. */
async function ensureRange(conn, rootId, name, cache) {
  if (cache.has(name)) return cache.get(name);
  const key = `${RANGE_KEY}${name}`;
  let cat = await one("SELECT id FROM categories WHERE source_key = :k", { k: key }, conn);
  if (!cat) {
    const slug = await freeSlug(conn, "categories", require("./parse.js").slugify(name));
    const sort = await one("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories WHERE parent_id = :p", { p: rootId }, conn);
    const r = await query("INSERT INTO categories (parent_id, slug, name, icon, sort_order, status, source_key) VALUES (:p, :s, :n, 'Zap', :o, 'hidden', :k)", { p: rootId, s: slug, n: name, o: sort.n, k: key }, conn);
    cat = { id: r.insertId };
  }
  cache.set(name, Number(cat.id));
  return Number(cat.id);
}

async function freeSlug(conn, table, base) {
  let slug = base;
  for (let i = 2; await one(`SELECT id FROM ${table} WHERE slug = :s`, { s: slug }, conn); i++) slug = `${base}-${i}`;
  return slug;
}

const detailParams = (row) => ({
  range: row.range, sub: row.subRange, platform: row.compatibility.platform, note: row.compatibility.note, hosts: row.compatibility.hosts,
  ref: row.compatibility.reference, hostNote: row.compatibility.hostNote, src: JSON.stringify(row.raw), hash: row.hash,
});

async function insertProduct(conn, row, categoryId) {
  const sku = row.partNumber || row.placeholderSku;
  const r = await query(
    `INSERT INTO products (sku, sku_search, slug, name, category_id, product_type, status, search_keywords, source_ref)
     VALUES (:sku, :ss, :slug, :name, :cat, :type, 'draft', :kw, :ref)`,
    { sku, ss: skuSearch(sku), slug: await freeSlug(conn, "products", row.slug), name: row.name, cat: categoryId, type: "transceiver", kw: row.searchKeywords, ref: `transceivers:${row.sourceKey}`.slice(0, 190) },
    conn
  );
  await query(
    `INSERT INTO product_transceiver_details (product_id, source_key, range_name, sub_range, platform, compatibility_note, platform_hosts, platform_reference, host_note, source_row, source_hash)
     VALUES (:id, :key, :range, :sub, :platform, :note, :hosts, :ref, :hostNote, :src, :hash)`,
    { id: r.insertId, key: row.sourceKey, ...detailParams(row) },
    conn
  );
  return Number(r.insertId);
}

async function updateProduct(conn, row, existing) {
  const id = Number(existing.product_id);
  const old = json(existing.source_row, {});
  // Only what changed in the file is written, so names edited in the admin panel survive.
  if (old.name !== row.raw.name) await query("UPDATE products SET name = :n WHERE id = :id", { n: row.name, id }, conn);
  const oldKeywords = require("./parse.js").parseRow(old, 0).searchKeywords;
  if ((existing.search_keywords || "") === oldKeywords) await query("UPDATE products SET search_keywords = :k WHERE id = :id", { k: row.searchKeywords, id }, conn);
  if (row.partNumber && existing.sku.startsWith(PLACEHOLDER_PREFIX)) await query("UPDATE products SET sku = :s, sku_search = :ss WHERE id = :id", { s: row.partNumber, ss: skuSearch(row.partNumber), id }, conn);
  await query(
    `UPDATE product_transceiver_details SET range_name = :range, sub_range = :sub, platform = :platform, compatibility_note = :note, platform_hosts = :hosts,
       platform_reference = :ref, host_note = :hostNote, source_row = :src, source_hash = :hash WHERE product_id = :id`,
    { id, ...detailParams(row) },
    conn
  );
  return id;
}

async function saveAttributes(conn, productId, row, attrIds) {
  await query("DELETE FROM product_attribute_values WHERE product_id = :p AND source = 'import'", { p: productId }, conn);
  for (const a of row.attributes) {
    // INSERT IGNORE: a value entered by staff (source = manual) wins over the file.
    await query(
      "INSERT IGNORE INTO product_attribute_values (product_id, attribute_id, value_text, value_number, filter_value, source) VALUES (:p, :a, :t, :n, :f, 'import')",
      { p: productId, a: attrIds.get(a.code), t: a.value, n: a.number, f: a.filter },
      conn
    );
  }
}

async function saveConfirmations(conn, productId, row, hasPartNumber) {
  const known = new Map((await query("SELECT field_code, status FROM product_confirmations WHERE product_id = :p", { p: productId }, conn)).map((c) => [c.field_code, c.status]));
  // Supply confirmed by management (recorded with a note) is not undone by a file that still carries the old remark.
  const reopen = "confirmed_by IS NULL AND NOT (field_code = 'supply' AND confirmed_value IS NOT NULL)";
  for (const c of row.confirmations) {
    if (c.code === "part_number" && hasPartNumber) continue; // an assigned part number is never taken back
    // Confirmed by staff: stays confirmed. Confirmed by an earlier file (no confirmed_by) and TBC again now: reopened.
    await query(
      `INSERT INTO product_confirmations (product_id, field_code, label, source_value, blocks_publish, sort_order) VALUES (:p, :c, :l, :v, :b, :s)
       ON DUPLICATE KEY UPDATE label = VALUES(label), source_value = VALUES(source_value), blocks_publish = VALUES(blocks_publish), sort_order = VALUES(sort_order),
         status = IF(${reopen}, 'pending', status), confirmed_value = IF(${reopen}, NULL, confirmed_value)`,
      { p: productId, c: c.code, l: c.label, v: c.sourceValue.slice(0, 1000), b: c.blocks ? 1 : 0, s: c.sort },
      conn
    );
    known.delete(c.code);
  }
  // Open in the last file, supplied in this one → confirmed by the import.
  for (const [code, status] of known) {
    if (status === "confirmed") continue;
    const value = code === "part_number" ? row.partNumber : (row.attributes.find((a) => a.code === code) || {}).value;
    await query(
      "UPDATE product_confirmations SET status = 'confirmed', confirmed_value = :v, confirmed_by = NULL, confirmed_at = CURRENT_TIMESTAMP(3) WHERE product_id = :p AND field_code = :c",
      { p: productId, c: code, v: value || null },
      conn
    );
  }
}

// ── Confirmation and publishing ─────────────────────────────────────────

const confirmationJson = (c) => ({ code: c.field_code, label: c.label, sourceValue: c.source_value, blocksPublish: Boolean(c.blocks_publish), status: c.status, confirmedValue: c.confirmed_value, confirmedAt: c.confirmed_at, confirmedBy: c.confirmed_by_email || null });

async function confirmationsFor(productId) {
  const rows = await query(
    `SELECT c.*, u.email AS confirmed_by_email FROM product_confirmations c LEFT JOIN users u ON u.id = c.confirmed_by WHERE c.product_id = :p ORDER BY c.sort_order`,
    { p: productId }
  );
  return rows.map(confirmationJson);
}

/** Open values that keep the product hidden. For enquiry-only products that is just the supply confirmation. */
async function blockers(productId, conn = null) {
  const rows = await query(
    `SELECT c.label FROM product_confirmations c LEFT JOIN product_transceiver_details d ON d.product_id = c.product_id
      WHERE c.product_id = :p AND c.status = 'pending' AND c.blocks_publish = 1 AND (COALESCE(d.enquiry_only, 0) = 0 OR c.field_code = 'supply') ORDER BY c.sort_order`,
    { p: productId },
    conn
  );
  return rows.map((r) => r.label);
}

/** Throws unless the product may be shown to customers. Products without confirmations are unaffected. */
async function assertPublishable(productId, conn = null) {
  const open = await blockers(productId, conn);
  if (open.length) throw conflict(`This product cannot be published yet. Still to be confirmed: ${open.join(", ")}. It can be published as enquiry-only from Catalog → Transceivers once that is approved.`, { pending: open });
}

/** A range becomes visible with its first published product. */
async function showRangeOf(productId, conn = null) {
  await query(
    "UPDATE categories c JOIN products p ON p.category_id = c.id SET c.status = 'active' WHERE p.id = :id AND c.status = 'hidden' AND c.source_key LIKE 'transceivers:%'",
    { id: productId },
    conn
  );
}

async function confirmField(productId, code, { value, reason } = {}, { user, req }) {
  const text = String(value ?? "").trim().slice(0, 1000);
  return tx(async (conn) => {
    const c = await one("SELECT * FROM product_confirmations WHERE product_id = :p AND field_code = :c FOR UPDATE", { p: productId, c: code }, conn);
    if (!c) throw notFound("Nothing to confirm for this field.");
    const p = await one("SELECT id, sku, name FROM products WHERE id = :p AND deleted_at IS NULL FOR UPDATE", { p: productId }, conn);
    if (!p) throw notFound("Product not found.");

    if (code === "part_number") {
      if (!p.sku.startsWith(PLACEHOLDER_PREFIX)) throw conflict("A part number is already assigned to this product.");
      if (!SKU_RE.test(text) || isTbc(text)) throw badRequest("Enter the confirmed Ixitek part number.");
      if (await one("SELECT id FROM products WHERE sku = :s AND id <> :p", { s: text, p: productId }, conn)) throw conflict("That part number already belongs to another product.");
      await query("UPDATE products SET sku = :s, sku_search = :ss WHERE id = :p", { s: text, ss: skuSearch(text), p: productId }, conn);
    } else if (ATTRIBUTE_FIELDS.has(code)) {
      if (!text || isTbc(text)) throw badRequest(`Enter the confirmed ${c.label.toLowerCase()}.`);
      if (text.length > 255) throw badRequest("Use at most 255 characters.");
      await query(
        `INSERT INTO product_attribute_values (product_id, attribute_id, value_text, value_number, filter_value, source)
         SELECT :p, id, :t, :n, :f, 'manual' FROM attributes WHERE code = :c
         ON DUPLICATE KEY UPDATE value_text = VALUES(value_text), value_number = VALUES(value_number), filter_value = VALUES(filter_value), source = 'manual'`,
        { p: productId, c: code, t: text, n: filterNumber(code, text), f: filterValue(code, text, p.name) },
        conn
      );
    }
    await query(
      "UPDATE product_confirmations SET status = 'confirmed', confirmed_value = :v, confirmed_by = :u, confirmed_at = CURRENT_TIMESTAMP(3) WHERE product_id = :p AND field_code = :c",
      { p: productId, c: code, v: text || null, u: user.id },
      conn
    );
    await audit.record({ req, action: "product.confirm", entityType: "product", entityId: productId, before: { field: code, value: c.source_value, status: c.status }, after: { field: code, value: text || null, status: "confirmed" }, reason }, conn);
  });
}

/** Publish every draft transceiver that has no blocking value left. */
async function publishReady({ req }) {
  const rows = await query(
    `SELECT p.id FROM products p JOIN product_transceiver_details d ON d.product_id = p.id
      WHERE p.deleted_at IS NULL AND p.status IN ('draft','review')
        AND NOT EXISTS (SELECT 1 FROM product_confirmations c WHERE c.product_id = p.id AND c.status = 'pending' AND c.blocks_publish = 1)`
  );
  let published = 0;
  for (const { id } of rows) {
    await tx(async (conn) => {
      const p = await one("SELECT status FROM products WHERE id = :id AND status IN ('draft','review') FOR UPDATE", { id }, conn);
      if (!p) return;
      await assertPublishable(id, conn);
      await query("UPDATE products SET status = 'active' WHERE id = :id", { id }, conn);
      await showRangeOf(id, conn);
      await audit.record({ req, action: "product.publish", entityType: "product", entityId: id, before: { status: p.status }, after: { status: "active" } }, conn);
      published++;
    });
  }
  return { published };
}

/**
 * Publish drafts on an enquiry basis while values are still open. Customers see
 * the confirmed specifications, "Part number on request" and "Request Pricing";
 * nothing unconfirmed is shown and the product cannot be ordered online.
 * Products whose supply is not confirmed stay hidden. `note` records who
 * approved it and is kept in the audit log.
 */
async function publishEnquiryOnly({ ids = null, note, req }) {
  const reason = String(note || "").trim().slice(0, 500);
  if (reason.length < 3) throw badRequest("Enter who approved this.");
  const rows = await query(
    `SELECT p.id, p.name FROM products p JOIN product_transceiver_details d ON d.product_id = p.id JOIN categories c ON c.id = p.category_id
      WHERE p.deleted_at IS NULL AND p.status IN ('draft','review') ORDER BY c.sort_order, p.id`
  );
  const wanted = Array.isArray(ids) ? new Set(ids.map(String)) : null;
  let published = 0;
  const skipped = [];
  for (const { id, name } of rows.filter((r) => !wanted || wanted.has(String(r.id)))) {
    await tx(async (conn) => {
      const p = await one("SELECT status FROM products WHERE id = :id AND status IN ('draft','review') FOR UPDATE", { id }, conn);
      if (!p) return;
      if (await one("SELECT 1 AS x FROM product_confirmations WHERE product_id = :id AND field_code = 'supply' AND status = 'pending'", { id }, conn)) {
        skipped.push(name);
        return;
      }
      await query("UPDATE product_transceiver_details SET enquiry_only = 1 WHERE product_id = :id", { id }, conn);
      await assertPublishable(id, conn);
      await query("UPDATE products SET status = 'active' WHERE id = :id", { id }, conn);
      await showRangeOf(id, conn);
      const open = await query("SELECT field_code FROM product_confirmations WHERE product_id = :id AND status = 'pending'", { id }, conn);
      await audit.record({ req, action: "product.publish_enquiry_only", entityType: "product", entityId: id, before: { status: p.status }, after: { status: "active", open: open.map((o) => o.field_code) }, reason }, conn);
      published++;
    });
  }
  return { published, skipped };
}

/** Admin overview: every record with what is still open. */
async function overview() {
  const rows = await query(
    `SELECT p.id, p.sku, p.slug, p.name, p.status, d.range_name, d.sub_range, d.platform, d.enquiry_only
       FROM product_transceiver_details d JOIN products p ON p.id = d.product_id JOIN categories c ON c.id = p.category_id
      WHERE p.deleted_at IS NULL ORDER BY c.sort_order, p.id`
  );
  const open = new Map();
  for (const c of await query("SELECT product_id, field_code, label, blocks_publish FROM product_confirmations WHERE status = 'pending' ORDER BY sort_order")) {
    const k = Number(c.product_id);
    if (!open.has(k)) open.set(k, []);
    open.get(k).push({ code: c.field_code, label: c.label, blocksPublish: Boolean(c.blocks_publish) });
  }
  const items = rows.map((r) => {
    const pending = open.get(Number(r.id)) || [];
    const draft = !PUBLIC_STATUSES.includes(r.status);
    return {
      id: String(r.id), slug: r.slug, name: r.name, range: r.range_name, subRange: r.sub_range, platform: r.platform, status: r.status,
      partNumber: r.sku.startsWith(PLACEHOLDER_PREFIX) ? null : r.sku, pending, ready: draft && !pending.some((p) => p.blocksPublish),
      enquiryOnly: Boolean(r.enquiry_only) && !draft && pending.some((p) => p.blocksPublish),
      enquiryReady: draft && pending.some((p) => p.blocksPublish) && !pending.some((p) => p.code === "supply"),
    };
  });
  return {
    items,
    summary: {
      products: items.length,
      ranges: new Set(items.map((i) => i.range)).size,
      published: items.filter((i) => PUBLIC_STATUSES.includes(i.status)).length,
      enquiryOnly: items.filter((i) => i.enquiryOnly).length,
      ready: items.filter((i) => i.ready).length,
      enquiryReady: items.filter((i) => i.enquiryReady).length,
      withoutPartNumber: items.filter((i) => !i.partNumber).length,
    },
  };
}

module.exports = { preview, importFile, overview, confirmationsFor, confirmField, assertPublishable, showRangeOf, publishReady, publishEnquiryOnly, PUBLIC_STATUSES, ROOT_SLUG };
