// Transceiver catalogue: CSV import, staff preview, filters, confirmation,
// publishing and product enquiries.
//
// The rows below are invented test data. The manager's draft file is not
// committed (it must not be published yet); point TRANSCEIVER_CSV at a local
// copy to also check every record of the real file:
//   TRANSCEIVER_CSV=/path/to/transceiver-catalog.csv npm test
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { parse } = require("csv-parse/sync");
const { request, db, resetDb, buildApp, createUser, agentFor, jobs } = require("./helpers.js");
const { COLUMNS, NVIDIA_WARNING, parseCsv, filterValue } = require("../src/modules/catalog/transceivers/parse.js");

const REAL = process.env.TRANSCEIVER_CSV;
const HEAD = Object.values(COLUMNS);
const base = { "Part number": "TBC - assign", "Fiber mode": "Singlemode", Wavelength: "1310 nm", Connector: "LC duplex", "Typical reach / length": "10 km typical", "Compatibility / coding": "Multi-vendor coding - confirm host platform", "Price (INR / unit)": "TBC", Availability: "TBC - in stock / lead time on request", Status: "DRAFT - confirm before publishing" };
const NV = "NVIDIA-platform variant: Switch-A (IHS) or Endpoint-B (RHS) - confirm coding & qualification; NVIDIA ref equivalent in notes";
const ROWS = [
  { ...base, Range: "SFP+ 10G", "Sub-range": "10G SR", "Product name": "SFP+ 10G SR Transceiver, 850nm, LC Duplex", "Form factor": "SFP+", "Data rate": "10G", "Reach type": "SR", "Fiber mode": "Multimode (OM3/OM4)", Wavelength: "850 nm" },
  { ...base, Range: "SFP+ 10G", "Sub-range": "10G LR", "Product name": "SFP+ 10G LR Transceiver, 1310nm, LC Duplex", "Form factor": "SFP+", "Data rate": "10G", "Reach type": "LR" },
  { ...base, Range: "DAC", "Sub-range": "10G DAC", "Product name": "SFP+ 10G Direct Attach Copper Cable (DAC), Passive", "Form factor": "SFP+ DAC", "Data rate": "10G", "Reach type": "DAC", "Fiber mode": "Copper", Wavelength: "-", Connector: "SFP+ to SFP+", "Typical reach / length": "Length options TBC (typically up to 7 m passive)" },
  { ...base, Range: "Twin", "Sub-range": "2xT4", "Product name": "OSFP Test Twin-Port 2xT4 Transceiver, Finned (IHS)", "Form factor": "OSFP twin-port IHS", "Data rate": "800G (2x400G)", "Reach type": "2xT4", Connector: "2x MPO-12/APC", "Compatibility / coding": `${NV} | Ref: REF-0001` },
  { ...base, Range: "Twin", "Sub-range": "2xT4 RHS", "Product name": "OSFP Test Twin-Port 2xT4 Transceiver, Flat-Top (RHS)", "Form factor": "OSFP twin-port RHS", "Data rate": "800G (2x400G)", "Reach type": "2xT4", Connector: "2x MPO-12/APC", "Compatibility / coding": `${NV} | Ref: REF-0002` },
  { ...base, Range: "Twin", "Sub-range": "T8", "Product name": "OSFP Test T8 Transceiver, MPO-16, Finned (IHS)", "Form factor": "OSFP IHS", "Data rate": "800G", "Reach type": "T8", Connector: "MPO-16/APC TBC", "Compatibility / coding": `${NV} | Proposed variant - confirm supply` },
  { ...base, Range: "Other", "Sub-range": "T8", "Product name": "QSFP-DD800 Test T8 Transceiver", "Form factor": "QSFP-DD800", "Data rate": "1.6T to 2x800G", "Reach type": "T8", "Fiber mode": "Multimode/Singlemode TBC", "Compatibility / coding": "Ethernet platforms - confirm host cage; not an NVIDIA OSFP-cage variant" },
];
const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = (rows) => Buffer.from([HEAD, ...rows.map((r) => HEAD.map((h) => r[h]))].map((r) => r.map(cell).join(",")).join("\n"));
const patch = (sub, changes, range) => ROWS.map((r) => (r["Sub-range"] === sub && (!range || r.Range === range) ? { ...r, ...changes } : r));

let app;
let server;
let owner;
let staff;
let customer;
const P = "/api/admin/catalog/preview";
const T = "/api/admin/catalog/transceivers";
const upload = (agent, path, buffer) => agent.post(`${T}/${path}`).attach("file", buffer, { filename: "transceivers.csv", contentType: "text/csv" });
const f = (o) => encodeURIComponent(Object.entries(o).flatMap(([k, vs]) => vs.map((v) => `${k}:${encodeURIComponent(v)}`)).join(","));
const idOf = async (slug) => (await db.one("SELECT id FROM products WHERE slug = :s", { s: slug })).id;

before(async () => {
  await resetDb();
  server = buildApp().listen(0);
  app = server;
  owner = await agentFor(app, await createUser("owner"));
  staff = await agentFor(app, await createUser("staff"));
  customer = await agentFor(app, await createUser("customer"));
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
});

test("parse: TBC values are never treated as specifications", () => {
  const rows = parseCsv(csv(ROWS));
  const bySub = (range, sub) => rows.find((r) => r.range === range && r.subRange === sub);
  const attr = (r, c) => (r.attributes.find((a) => a.code === c) || {}).value;
  assert.equal(rows.length, ROWS.length);
  for (const r of rows) {
    assert.deepEqual(r.errors, []);
    assert.equal(r.partNumber, null);
    assert.ok(!r.attributes.some((a) => /TBC/i.test(a.value)), r.name);
    assert.ok(r.confirmations.some((c) => c.code === "part_number" && c.blocks));
    assert.ok(r.confirmations.some((c) => c.code === "price" && !c.blocks));
  }
  assert.equal(attr(bySub("DAC", "10G DAC"), "length_label"), undefined);
  assert.equal(attr(bySub("DAC", "10G DAC"), "wavelength"), undefined, "'-' is not a wavelength");
  assert.equal(attr(bySub("Twin", "T8"), "connector"), "MPO-16", "the part stated in the product name is kept");
  assert.equal(attr(bySub("Other", "T8"), "fiber_mode"), undefined);
  assert.equal(attr(bySub("Twin", "2xT4"), "heatsink"), "IHS (finned heatsink)");
  assert.equal(attr(bySub("Twin", "2xT4 RHS"), "heatsink"), "RHS (flat-top heatsink)");
  assert.equal(bySub("Twin", "2xT4").compatibility.reference, "REF-0001");
  assert.equal(bySub("Twin", "2xT4").compatibility.hosts, "Switch-A (IHS) or Endpoint-B (RHS)");
  assert.equal(bySub("Twin", "T8").compatibility.hostNote, null, "internal supply note is not customer text");
  assert.equal(bySub("Other", "T8").compatibility.platform, "ethernet");
  assert.equal(filterValue("data_rate", "1.6T to 2x800G", ""), "1.6T");
  assert.equal(filterValue("form_factor", "SFP+ DAC", "SFP+ 10G DAC"), "SFP+");
});

test("import: permissions, preview writes nothing, all rows or none, no duplicates", async () => {
  assert.equal((await upload(staff, "import", csv(ROWS))).status, 403);
  const pre = await upload(owner, "preview", csv(ROWS));
  assert.equal(pre.status, 200, JSON.stringify(pre.body));
  assert.equal(pre.body.summary.create, 7);
  const count = async () => Number((await db.one("SELECT COUNT(*) c FROM products")).c);
  assert.equal(await count(), 0);

  const dup = await upload(owner, "import", csv([...ROWS, ROWS[0]]));
  assert.equal(dup.status, 400);
  assert.match(dup.body.details[0].errors[0], /already used on row 2/);
  assert.equal(await count(), 0, "one bad row → nothing imported");
  assert.equal((await upload(owner, "import", Buffer.from("a,b\n1,2"))).status, 400);

  const imp = await upload(owner, "import", csv(ROWS));
  assert.equal(imp.status, 201, JSON.stringify(imp.body));
  assert.equal(await count(), 7);
  assert.equal(imp.body.summary.ranges.length, 4);
  const again = await upload(owner, "import", csv(ROWS));
  assert.equal(again.body.summary.unchanged, 7);
  assert.equal(await count(), 7, "re-import creates no duplicates");
  assert.equal(Number((await db.one("SELECT COUNT(*) c FROM products WHERE status <> 'draft'")).c), 0);
  assert.equal(Number((await db.one("SELECT COUNT(*) c FROM categories WHERE source_key LIKE 'transceivers:%'")).c), 4);
});

test("drafts are invisible to customers everywhere", async () => {
  const slug = "sfp-plus-10g-sr";
  const menu = await request(app).get("/api/catalog/menu");
  const root = menu.body.categories.find((c) => c.slug === "optical-transceivers");
  assert.equal(root.totalProducts, 0);
  assert.equal(root.children.length, 0);
  assert.equal((await request(app).get("/api/catalog/categories/sfp-plus-10g")).status, 404);
  assert.equal((await request(app).get(`/api/catalog/products/${slug}`)).status, 404);
  assert.equal((await request(app).get("/api/catalog/products?category=optical-transceivers")).body.total, 0);
  assert.equal((await request(app).get("/api/catalog/products?q=SFP&preview=1")).body.total, 0);
  assert.equal((await request(app).get("/api/catalog/search/suggest?q=SFP")).body.products.length, 0);
  assert.ok(!(await request(app).get("/sitemap.xml")).text.includes(slug));
  assert.notEqual((await request(app).post("/api/shop/cart/items").send({ slug, qty: 1 })).status, 200);
  assert.equal((await request(app).get(`${P}/products`)).status, 401);
  assert.equal((await customer.get(`${P}/products`)).status, 403);
  const enq = await request(app).post("/api/enquiries").send({ name: "A", email: "a@b.co", message: "x", productSlug: slug });
  assert.equal(enq.status, 400, "a draft cannot be probed through the enquiry form");
});

test("staff preview: ranges, details, search and every filter, alone and combined", async () => {
  const cat = await staff.get(`${P}/categories/optical-transceivers`);
  assert.equal(cat.status, 200);
  assert.match(cat.headers["cache-control"], /no-store/);
  assert.deepEqual(cat.body.category.children.map((c) => [c.name, c.totalProducts]), [["SFP+ 10G", 2], ["DAC", 1], ["Twin", 3], ["Other", 1]]);
  assert.deepEqual(cat.body.category.children[2].products.map((p) => p.label), ["2xT4", "2xT4 RHS", "T8"]);

  const list = async (qs) => (await staff.get(`${P}/products?category=optical-transceivers&limit=96&${qs}`)).body;
  const total = async (qs) => (await list(qs)).total;
  assert.equal(await total(""), 7);
  assert.equal(await total("q=Finned"), 2);
  assert.equal(await total("q=800G"), 4);
  assert.equal(await total("q=OSFP"), 3);
  assert.equal(await total("q=Twin"), 3, "range name");
  assert.equal(await total("q=REF-0002"), 1);
  assert.equal(await total("q=1600G"), 1, "1600G finds 1.6T products");
  const one = async (o) => total(`f=${f(o)}`);
  assert.equal(await one({ form_factor: ["SFP+"] }), 3);
  assert.equal(await one({ form_factor: ["OSFP"] }), 3);
  assert.equal(await one({ data_rate: ["800G"] }), 3);
  assert.equal(await one({ data_rate: ["10G", "1.6T"] }), 4);
  assert.equal(await one({ reach_type: ["T8"] }), 2);
  assert.equal(await one({ fiber_mode: ["Singlemode"] }), 4);
  assert.equal(await one({ fiber_mode: ["Multimode"] }), 1);
  assert.equal(await one({ fiber_mode: ["Copper"] }), 1);
  assert.equal(await one({ connector: ["2x MPO-12/APC"] }), 2);
  assert.equal(await one({ form_factor: ["OSFP"], reach_type: ["T8"], connector: ["MPO-16"] }), 1);
  assert.equal(await one({ form_factor: ["SFP+"], fiber_mode: ["Multimode"], data_rate: ["800G"] }), 0);
  assert.deepEqual((await list("")).facets.find((x) => x.code === "data_rate").values.map((v) => `${v.value}:${v.count}`), ["10G:3", "800G:3", "1.6T:1"]);

  assert.equal(await total("inStock=1"), 0);
  const wh = await owner.post("/api/admin/inventory/warehouses").send({ code: "TX1", name: "Test" });
  const id = await idOf("sfp-plus-10g-lr");
  await db.query("INSERT INTO inventory_levels (product_id, warehouse_id, on_hand) VALUES (:p, :w, 5)", { p: id, w: wh.body.warehouse?.id || (await db.one("SELECT id FROM warehouses WHERE code = 'TX1'")).id });
  assert.equal(await total("inStock=1"), 1);
  assert.equal(await total(`inStock=1&f=${f({ reach_type: ["SR"] })}`), 0);

  const ihs = (await staff.get(`${P}/products/osfp-2xt4`)).body.product;
  const rhs = (await staff.get(`${P}/products/osfp-2xt4-rhs`)).body.product;
  assert.notEqual(ihs.id, rhs.id);
  assert.equal(ihs.sku, null, "the internal placeholder is never presented as a part number");
  assert.equal(ihs.price, null);
  assert.equal(ihs.transceiver.compatibility.warning, NVIDIA_WARNING);
  assert.equal(NVIDIA_WARNING, "NVIDIA-platform compatible, subject to qualification.");
  assert.ok(ihs.transceiver.pending.some((x) => x.code === "part_number"));
  assert.equal((await staff.get(`${P}/products/qsfp-dd800-t8`)).body.product.transceiver.compatibility.warning, null);
});

test("publishing: blocked until every blocking value is confirmed, then public without internal data", async () => {
  const id = await idOf("osfp-t8");
  const blocked = await owner.put(`/api/admin/catalog/products/${id}`).send({ status: "active" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Ixitek part number.*Connector polish/);
  assert.equal((await owner.put(`/api/admin/catalog/products/${id}`).send({ status: "review" })).status, 200);

  const put = (field, value, who = owner) => who.put(`${T}/${id}/confirmations/${field}`).send({ value });
  assert.equal((await put("part_number", "IX-1", staff)).status, 403);
  assert.equal((await put("part_number", "TBC")).status, 400);
  assert.equal((await put("part_number", "IX-TEST-T8")).status, 200);
  assert.equal((await put("part_number", "IX-OTHER")).status, 409);
  assert.equal((await put("connector", "")).status, 400);
  assert.equal((await put("connector", "MPO-16/APC")).status, 200);
  for (const c of ["compatibility", "supply", "sign_off"]) assert.equal((await put(c, "")).status, 200);
  assert.equal((await owner.get(T)).body.summary.ready, 1);
  assert.equal((await owner.post(`${T}/publish-ready`).send({})).body.published, 1);

  const pub = await request(app).get("/api/catalog/products/osfp-t8");
  assert.equal(pub.status, 200);
  assert.equal(pub.body.product.sku, "IX-TEST-T8");
  assert.equal(pub.body.product.transceiver.specs.find((s) => s.code === "connector").value, "MPO-16/APC");
  assert.ok(!/TBC|DRAFT|confirm supply/i.test(JSON.stringify(pub.body)), "nothing unconfirmed in customer JSON");
  assert.equal(pub.body.product.transceiver.pending, undefined);
  const menu = await request(app).get("/api/catalog/menu");
  assert.deepEqual(menu.body.categories.find((c) => c.slug === "optical-transceivers").children.map((c) => c.name), ["Twin"], "only the range with a published product is visible");
  assert.equal((await request(app).get("/api/catalog/products?q=IX-TEST-T8")).body.items[0].slug, "osfp-t8");
  assert.equal((await request(app).post("/api/catalog/products/osfp-t8/view")).status, 204);
  assert.equal((await request(app).post("/api/catalog/products/osfp-2xt4/view")).status, 404, "drafts are not counted");
});

test("updated file: fills open values, keeps staff edits, never publishes, reopens TBC", async () => {
  const sr = await idOf("sfp-plus-10g-sr");
  await owner.put(`/api/admin/catalog/products/${sr}`).send({ shortDescription: "Edited by staff" });
  const done = { "Part number": "IX-10G-SR", Status: "CONFIRMED" };
  const up = await upload(owner, "import", csv(patch("10G SR", done)));
  assert.equal(up.body.summary.update, 1, JSON.stringify(up.body));
  assert.equal(up.body.summary.unchanged, 6);
  const p = await db.one("SELECT sku, status, short_description FROM products WHERE id = :id", { id: sr });
  assert.deepEqual({ ...p }, { sku: "IX-10G-SR", status: "draft", short_description: "Edited by staff" });
  assert.equal((await owner.put(`/api/admin/catalog/products/${sr}`).send({ status: "active" })).status, 200);

  const clash = await upload(owner, "import", csv(patch("10G LR", { "Part number": "IX-10G-SR" })));
  assert.equal(clash.status, 400);

  // The whole original file again: the confirmed row goes back to TBC and leaves the shop; staff confirmations stay.
  const back = await upload(owner, "import", csv(ROWS.slice(0, 6)));
  assert.equal(back.status, 201);
  assert.equal(back.body.summary.unpublished, 1);
  assert.deepEqual(back.body.summary.missingFromFile, ["QSFP-DD800 Test T8 Transceiver"]);
  assert.equal((await request(app).get("/api/catalog/products/sfp-plus-10g-sr")).status, 404);
  assert.equal((await request(app).get("/api/catalog/products/osfp-t8")).body.product.transceiver.specs.find((s) => s.code === "connector").value, "MPO-16/APC");
  assert.equal((await db.one("SELECT sku FROM products WHERE id = :id", { id: sr })).sku, "IX-10G-SR", "an assigned part number is never taken back");
  assert.equal(Number((await db.one("SELECT COUNT(*) c FROM products WHERE deleted_at IS NULL")).c), 7, "rows missing from a file are kept");
});

test("enquiry-only: published with open values hidden, supply still blocks, not sold online", async (t) => {
  const E = `${T}/publish-enquiry-only`;
  await upload(owner, "import", csv(ROWS));
  const lr = await idOf("sfp-plus-10g-lr");
  const dac = await idOf("sfp-plus-10g-dac");
  assert.equal((await staff.post(E).send({ ids: [lr], note: "Manager" })).status, 403);
  assert.equal((await owner.post(E).send({ ids: [lr] })).status, 400, "who approved it is required");
  const before = (await owner.get(T)).body;
  assert.equal(before.summary.enquiryReady, 6, JSON.stringify(before.summary));

  // A product whose supply is not confirmed stays hidden.
  const held = csv(ROWS.map((r) => (r["Sub-range"] === "2xT4" ? { ...r, "Compatibility / coding": `${r["Compatibility / coding"]} | Proposed variant - confirm supply` } : r)));
  assert.equal((await upload(owner, "import", held)).status, 201);
  const out = await owner.post(E).send({ note: "Manager, 1 Jan" });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.published, 5);
  assert.deepEqual(out.body.skipped, [ROWS.find((r) => r["Sub-range"] === "2xT4")["Product name"]]);
  assert.equal((await request(app).get("/api/catalog/products/osfp-2xt4")).status, 404);
  const log = await db.one("SELECT reason, after_json FROM audit_logs WHERE action = 'product.publish_enquiry_only' AND entity_id = :id", { id: String(lr) });
  assert.equal(log.reason, "Manager, 1 Jan");

  // Customers: confirmed values only, no placeholder, no TBC, no price.
  const list = await request(app).get("/api/catalog/products?category=optical-transceivers&limit=96");
  assert.equal(list.body.total, 6);
  const pages = [JSON.stringify(list.body), JSON.stringify((await request(app).get("/api/catalog/categories/optical-transceivers")).body)];
  for (const i of list.body.items) pages.push(JSON.stringify((await request(app).get(`/api/catalog/products/${i.slug}`)).body));
  for (const s of pages) assert.ok(!/TBC|DRAFT|confirm supply|pending/i.test(s), "nothing unconfirmed in customer JSON");
  const p = (await request(app).get("/api/catalog/products/sfp-plus-10g-dac")).body.product;
  assert.equal(p.sku, null);
  assert.deepEqual(p.transceiver.onRequest, [{ code: "length_label", label: "Cable Length" }]);
  assert.equal(p.images[0].representative, true);
  assert.equal((await request(app).get("/api/catalog/products/qsfp-dd800-t8")).body.product.images.length, 0, "no image for a product without a matching one");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60 * 1000 }); // the sitemap is cached for 15 minutes
  const sitemap = (await request(app).get("/sitemap.xml")).text;
  t.mock.timers.reset();
  assert.equal((sitemap.match(/\/product\//g) || []).length, 6, "published products are in the sitemap");
  assert.ok(!sitemap.includes("osfp-2xt4<"));
  assert.equal((await request(app).get("/api/catalog/products?q=TBC")).body.total, 0, "placeholders are not searchable");
  assert.equal((await request(app).get("/api/catalog/products/TBC-SFP-PLUS-10G-DAC")).status, 404);

  // Not sold online while values are open, even if a price exists.
  await db.query("INSERT INTO product_selling_prices (product_id, selling_price_usd, source) VALUES (:p, 10, 'override')", { p: dac });
  assert.equal((await request(app).get("/api/catalog/products/sfp-plus-10g-dac")).body.product.price, null);
  const add = await request(app).post("/api/shop/cart/items").send({ slug: "sfp-plus-10g-dac", qty: 1 });
  assert.equal(add.status, 400);
  assert.match(add.body.error, /on enquiry/);
  const quick = await request(app).post("/api/shop/quick-order/validate").send({ text: "TBC-SFP-PLUS-10G-DAC 2" });
  assert.equal(quick.body.lines[0].status, "not_found");

  // Enquiry and quotation work without a part number.
  const enq = await request(app).post("/api/enquiries").send({ name: "B", email: "b@acme.test", message: "Lengths?", productSlug: "sfp-plus-10g-dac" });
  assert.equal(enq.status, 201, JSON.stringify(enq.body));
  assert.ok(!/TBC/.test(JSON.stringify(enq.body)));
  const rfq = await request(app).post("/api/shop/rfq").send({ name: "B", email: "b@acme.test", country: "IN", items: [{ productId: dac, sku: "", description: "", qty: 5 }] });
  assert.equal(rfq.status, 201, JSON.stringify(rfq.body));
  const line = await db.one("SELECT sku, description, product_id FROM rfq_items ORDER BY id DESC LIMIT 1");
  assert.deepEqual({ ...line, product_id: Number(line.product_id) }, { sku: "", description: "SFP+ 10G Direct Attach Copper Cable (DAC), Passive", product_id: Number(dac) });

  // Later files fill in the open values; products stay published and keep their address.
  const same = await upload(owner, "import", held);
  assert.equal(same.body.summary.unpublished, 0);
  const fill = await upload(owner, "import", csv(ROWS.map((r) => (r["Sub-range"] === "10G DAC" ? { ...r, "Part number": "IX-DAC-1", "Typical reach / length": "1 m, 3 m" } : r))));
  assert.equal(fill.body.summary.unpublished, 0, JSON.stringify(fill.body));
  const filled = (await request(app).get("/api/catalog/products/sfp-plus-10g-dac")).body.product;
  assert.equal(filled.sku, "IX-DAC-1");
  assert.equal(filled.transceiver.specs.find((s) => s.code === "length_label").value, "1 m, 3 m");
  assert.deepEqual(filled.transceiver.onRequest, []);
  assert.equal(filled.price, null, "still on enquiry until coding and sign-off are confirmed");
  await upload(owner, "import", csv(ROWS.map((r) => (r["Sub-range"] === "10G DAC" ? { ...r, "Part number": "IX-DAC-1", "Typical reach / length": "1 m, 3 m", Status: "CONFIRMED" } : r))));
  assert.equal((await request(app).get("/api/catalog/products/sfp-plus-10g-dac")).body.product.price.amount, "10.00", "fully confirmed: normal purchasing");
  assert.equal((await request(app).post("/api/shop/cart/items").send({ slug: "sfp-plus-10g-dac", qty: 1 })).status < 300, true);
});

test("product enquiry: details come from the catalog and reach admin, email and CRM", async () => {
  await require("../src/core/settings.js").set("company.sales_email", "sales@test.local").catch(() => {});
  const bad = await request(app).post("/api/enquiries").send({ name: "", email: "x", productSlug: "osfp-t8" });
  assert.equal(bad.status, 400);
  const res = await request(app).post("/api/enquiries").send({ type: "enquiry", name: "Buyer", company: "Acme Networks", email: "buyer@acme.test", phone: "+91 98765 43210", message: "Price for 10?", productSlug: "osfp-t8", category: "spoofed", product: { name: "spoofed" } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await jobs.drain();
  const rec = (await staff.get("/api/enquiries")).body.records.find((r) => r.email === "buyer@acme.test");
  assert.equal(rec.company, "Acme Networks");
  assert.equal(rec.category, "Twin");
  assert.equal(rec.product.partNumber, "IX-TEST-T8");
  assert.equal(rec.product.note, NVIDIA_WARNING);
  assert.ok(rec.product.specs.some((s) => s.label === "Data Rate" && s.value === "800G"));
  const lead = await db.one("SELECT notes FROM crm_leads WHERE email = 'buyer@acme.test'");
  assert.match(lead.notes, /IX-TEST-T8/);
  const mail = await require("../src/modules/email/templates.js").render("enquiry_new_internal", { enquiry: rec });
  assert.match(mail.text, /Part number: IX-TEST-T8/);
  const plain = await request(app).post("/api/enquiries").send({ name: "Plain", email: "plain@acme.test", message: "hello", category: "fiber-optics" });
  assert.equal(plain.body.record.product, null, "ordinary enquiries are unchanged");
});

test("real file: every record matches the CSV", { skip: !(REAL && fs.existsSync(REAL)) && "TRANSCEIVER_CSV not set" }, async () => {
  await resetDb();
  owner = await agentFor(app, await createUser("owner"));
  const buffer = fs.readFileSync(REAL);
  const src = parse(buffer, { columns: true, bom: true, skip_empty_lines: true });
  assert.equal(src.length, 52);
  const imp = await upload(owner, "import", buffer);
  assert.equal(imp.status, 201, JSON.stringify(imp.body));
  assert.equal(imp.body.summary.create, 52);
  assert.equal((await upload(owner, "import", buffer)).body.summary.unchanged, 52);

  const cat = (await owner.get(`${P}/categories/optical-transceivers`)).body.category;
  const expected = [];
  for (const r of src) (expected.find((e) => e[0] === r.Range) || expected[expected.push([r.Range, 0]) - 1])[1]++;
  assert.equal(expected.length, 12);
  assert.deepEqual(cat.children.map((c) => [c.name, c.totalProducts]), expected);

  const items = (await owner.get(`${P}/products?category=optical-transceivers&limit=96`)).body.items;
  assert.equal(items.length, 52);
  assert.deepEqual(items.map((i) => i.name), src.map((r) => r["Product name"]), "names and order exactly as supplied");
  const SPEC = { form_factor: "Form factor", data_rate: "Data rate", reach_type: "Reach type", fiber_mode: "Fiber mode", wavelength: "Wavelength", connector: "Connector" };
  for (const [i, r] of src.entries()) {
    const p = (await owner.get(`${P}/products/${items[i].slug}`)).body.product;
    const spec = Object.fromEntries(p.transceiver.specs.map((s) => [s.code, s.value]));
    const open = Object.fromEntries(p.transceiver.pending.map((c) => [c.code, c.sourceValue]));
    for (const [code, col] of [...Object.entries(SPEC), [/\b(AOC|DAC|ACC)\b/.test(r["Reach type"]) ? "length_label" : "reach_distance", "Typical reach / length"]]) {
      if (r[col] === "-") assert.ok(!(code in spec) && !(code in open), `${r["Product name"]}: ${col}`);
      else if (/TBC/.test(r[col])) {
        assert.equal(open[code], r[col], `${r["Product name"]}: ${col} kept as unconfirmed`);
        assert.ok(!/TBC/.test(spec[code] || ""));
      } else assert.equal(spec[code], r[col], `${r["Product name"]}: ${col}`);
    }
    assert.equal(p.transceiver.compatibility.note, r["Compatibility / coding"]);
    assert.equal(Boolean(p.transceiver.compatibility.warning), /^NVIDIA-platform variant/.test(r["Compatibility / coding"]));
    assert.equal(/IHS|RHS/.test(r["Form factor"]), /heatsink/.test(spec.heatsink || ""), r["Product name"]);
    assert.equal(p.sku, null);
    assert.equal(p.price, null);
    assert.equal(p.status, "draft");
  }

  // Every filter value returns exactly the products it counts, and each product is found by name.
  const all = (await owner.get(`${P}/products?category=optical-transceivers&limit=96`)).body;
  for (const facet of all.facets) {
    for (const v of facet.values) {
      const r = (await owner.get(`${P}/products?category=optical-transceivers&limit=96&f=${f({ [facet.code]: [v.value] })}`)).body;
      assert.equal(r.total, v.count, `${facet.name} = ${v.value}`);
      assert.equal(r.items.length, v.count);
    }
  }
  assert.equal(all.facets.find((x) => x.code === "form_factor").values.reduce((n, v) => n + v.count, 0), 52);
  assert.equal(all.facets.find((x) => x.code === "data_rate").values.reduce((n, v) => n + v.count, 0), 52);
  assert.equal(all.facets.find((x) => x.code === "reach_type").values.reduce((n, v) => n + v.count, 0), 52);
  assert.equal((await owner.post(`${T}/publish-ready`).send({})).body.published, 0, "nothing is ready before confirmation");
  assert.equal((await request(app).get("/api/catalog/products?category=optical-transceivers")).body.total, 0);

  // Enquiry-only: everything except the two variants whose supply is open, with an image that matches the row.
  const pub = await owner.post(`${T}/publish-enquiry-only`).send({ note: "Test" });
  assert.equal(pub.body.published, 50, JSON.stringify(pub.body));
  assert.equal(pub.body.skipped.length, 2);
  const live = (await request(app).get("/api/catalog/products?category=optical-transceivers&limit=96")).body.items;
  assert.equal(live.length, 50);
  assert.equal(new Set(live.map((i) => i.image && i.image.url)).size, 50, "each product has its own image");
  for (const i of live) {
    const body = JSON.stringify((await request(app).get(`/api/catalog/products/${i.slug}`)).body);
    assert.ok(!/TBC|DRAFT|confirm supply|confirm availability/i.test(body), `${i.name}: ${(body.match(/.{40}(TBC|DRAFT).{40}/) || [])[0]}`);
    assert.ok(fs.existsSync(`${__dirname}/../../ixitek-frontend/public${i.image.url}`), i.image.url);
  }
});
