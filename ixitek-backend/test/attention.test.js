// Navigation reminder dots: every section counts up when staff have something
// to do and returns to zero once it is handled, through the real workflows.
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { request, db, resetDb, buildApp, createUser, agentFor, createTestProduct } = require("./helpers.js");
const inventory = require("../src/modules/inventory/inventoryService.js");

let server;
let owner;
let buyer;
let pid;
let whId;
const ADDRESS = { contactName: "Asha Buyer", companyName: "Test Networks", line1: "12 Test Road", city: "Pune", state: "MH", postalCode: "411001", countryCode: "IN", phone: "+91 90000 00000" };
const counts = async (agent = owner) => (await agent.get("/api/admin/attention")).body.counts;
const ok = (r) => (assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`), r.body);
async function expectCounts(expected, message) {
  const c = await counts();
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((k) => [k, c[k]])), expected, message);
}

async function placeOrder(qty, paymentMethod = "bank_transfer") {
  ok(await buyer.post("/api/shop/cart/items").send({ sku: "T-ATT-1", qty }));
  return ok(await buyer.post("/api/shop/checkout/place").send({ shipping: ADDRESS, billingSameAsShipping: true, currency: "USD", shippingMethod: "air", paymentMethod, acceptTerms: true, taxId: "27ABCDE1234F1Z0", idempotencyKey: `att-${Date.now()}-${qty}-key` })).orderNumber;
}

before(async () => {
  await resetDb();
  server = buildApp().listen(0);
  owner = await agentFor(server, await createUser("owner"));
  await createUser("customer", "buyer@test.local");
  buyer = await agentFor(server, { email: "buyer@test.local", password: "Passw0rd!" });
  pid = await createTestProduct({ sku: "T-ATT-1", exw: "65", weightKg: "0.5", dims: [200, 150, 20], margin: 30 });
  whId = (await db.query("INSERT INTO warehouses (code, name, country_code, is_default) VALUES ('BLR', 'Test WH', 'IN', 1)")).insertId;
  await inventory.adjust({ productId: pid, warehouseId: whId, operation: "increase", quantity: 20, reason: "Opening stock (test)" });
  process.env.EMAIL_PROVIDER = "log";
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
});

test("nothing waiting: every section is zero", async () => {
  const c = await counts();
  assert.deepEqual(Object.keys(c).sort(), ["companies", "crm", "enquiries", "orders", "procurement", "quotes", "returns", "rfqs", "shipping", "tickets", "universityEnrollments", "universityRetakes", "universityVideos"]);
  assert.ok(Object.values(c).every((n) => n === 0), JSON.stringify(c));
});

test("orders and shipping: lit from the bank transfer until dispatched; then returns until completed", async () => {
  const n = await placeOrder(2);
  await expectCounts({ orders: 1, shipping: 0 }, "bank transfer to record");
  const { total } = await db.one("SELECT total FROM orders WHERE order_number = :n", { n });
  ok(await owner.post(`/api/admin/finance/orders/${n}/payments`).send({ amount: total, reference: `UTR-${n}` }));
  await expectCounts({ orders: 1, shipping: 1 }, "paid: to process and ship");
  const { shipmentNumber } = ok(await owner.post(`/api/admin/shipping/orders/${n}/shipments`).send({ carrier: "own" }));
  ok(await owner.post(`/api/admin/shipping/shipments/${shipmentNumber}/status`).send({ status: "shipped" }));
  await expectCounts({ orders: 0, shipping: 0 }, "dispatched");
  ok(await owner.post(`/api/admin/shipping/shipments/${shipmentNumber}/status`).send({ status: "exception" }));
  await expectCounts({ orders: 0, shipping: 1 }, "delivery problem");
  ok(await owner.post(`/api/admin/shipping/shipments/${shipmentNumber}/status`).send({ status: "delivered" }));
  await expectCounts({ orders: 0, shipping: 0 }, "delivered");

  const item = (await buyer.get(`/api/shop/orders/${n}`)).body.order.items[0].id;
  const { rmaNumber } = ok(await buyer.post(`/api/account/orders/${n}/returns`).send({ kind: "return", reason: "defective", notes: "Fails loss test", items: [{ orderItemId: item, qty: 1 }] }));
  const move = async (body) => ok(await owner.post(`/api/admin/returns/${rmaNumber}`).send(body));
  await expectCounts({ returns: 1 });
  await move({ status: "approved", note: "Ship it back." });
  await expectCounts({ returns: 1 });
  await move({ status: "awaiting_return" });
  await expectCounts({ returns: 0 }, "waiting for the customer's parcel");
  await move({ status: "received", note: "Received", restock: [{ orderItemId: item, qty: 1, warehouseId: whId, condition: "Damaged box" }] });
  await expectCounts({ returns: 1, orders: 1 }, "inspect the goods and refund the order");
  await move({ status: "completed", resolution: "Refunded" });
  const pay = await db.one("SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.order_number = :n", { n });
  ok(await owner.post(`/api/admin/finance/payments/${pay.id}/refund`).send({ idempotencyKey: "att-refund-key-1", reason: "Return received", reference: "UTR-REF-1" }));
  await expectCounts({ returns: 0, orders: 0 });
});

test("cancelled orders and unpaid card orders do not light the orders dot", async () => {
  const n = await placeOrder(1);
  await db.query("UPDATE orders SET payment_method = 'razorpay' WHERE order_number = :n", { n });
  await expectCounts({ orders: 0 }, "the customer still has to pay");
  await db.query("UPDATE orders SET payment_method = 'bank_transfer' WHERE order_number = :n", { n });
  await expectCounts({ orders: 1 });
  ok(await owner.post(`/api/admin/commerce/orders/${n}/status`).send({ status: "cancelled", note: "Never paid" }));
  await expectCounts({ orders: 0 });
});

test("RFQs and quotations: lit until answered and sent", async () => {
  const { rfqNumber, accessToken } = ok(await request(server).post("/api/shop/rfq").send({ name: "Rita", email: "rita@test.local", country: "AE", items: [{ sku: "T-ATT-1", qty: 100 }], message: "Project Alpha" }));
  await expectCounts({ rfqs: 1, quotes: 0 });
  ok(await owner.patch(`/api/admin/commerce/rfqs/${rfqNumber}`).send({ status: "info_requested", message: "Which polish?" }));
  await expectCounts({ rfqs: 0 }, "waiting for the customer");
  ok(await request(server).post(`/api/shop/rfqs/${rfqNumber}/messages?token=${accessToken}`).send({ body: "UPC please" }));
  await expectCounts({ rfqs: 1 }, "customer replied");
  const rfq = await db.one("SELECT id FROM rfqs WHERE rfq_number = :n", { n: rfqNumber });
  const { quoteNumber } = ok(await owner.post("/api/admin/commerce/quotes").send({ rfqId: rfq.id, currency: "USD", incoterm: "DAP", lines: [{ productId: pid, qty: 100, unitPrice: "80.00" }] }));
  await expectCounts({ rfqs: 0, quotes: 1 }, "draft quote to send");
  ok(await owner.post(`/api/admin/commerce/quotes/${quoteNumber}/send`).send({}));
  await expectCounts({ rfqs: 0, quotes: 0 });
});

test("companies, enquiries, tickets, CRM and procurement: lit until handled", async () => {
  const company = await db.query("INSERT INTO companies (legal_name, country_code, status) VALUES ('Ganga Networks', 'IN', 'pending')");
  await expectCounts({ companies: 1 });
  ok(await owner.patch(`/api/admin/companies/${company.insertId}`).send({ status: "approved", reason: "Verified" }));
  await expectCounts({ companies: 0 });

  const { record } = ok(await request(server).post("/api/enquiries").send({ name: "Lead", email: "lead@test.local", message: "Need patch cords" }));
  await expectCounts({ enquiries: 1 });
  ok(await owner.patch(`/api/enquiries/${record.id}`).send({ status: "read" }));
  await expectCounts({ enquiries: 0 });

  const { ticketNumber, accessToken } = ok(await request(server).post("/api/support/tickets").send({ name: "Guest", email: "guest@test.local", subject: "Datasheet needed", category: "technical", message: "Please share the spec." }));
  await expectCounts({ tickets: 1 });
  ok(await owner.post(`/api/admin/tickets/${ticketNumber}/messages`).send({ body: "Here it is." }));
  await expectCounts({ tickets: 0 });
  ok(await request(server).post(`/api/support/tickets/${ticketNumber}/messages?token=${accessToken}`).send({ body: "One more question" }));
  await expectCounts({ tickets: 1 }, "customer wrote again");

  const { lead } = ok(await owner.post("/api/admin/crm/leads").send({ name: "Follow Me", nextFollowUp: "2020-01-01" }));
  const act = ok(await owner.post("/api/admin/crm/activities").send({ entityType: "lead", entityId: lead.id, kind: "call", subject: "Call", dueAt: new Date(Date.now() - 864e5).toISOString() }));
  ok(await owner.post("/api/admin/crm/activities").send({ entityType: "lead", entityId: lead.id, kind: "call", subject: "Later", dueAt: new Date(Date.now() + 2 * 864e5).toISOString() }));
  await expectCounts({ crm: 2 }, "one overdue call and one overdue follow-up; the future call does not count");
  const actId = act.id || (await db.one("SELECT id FROM crm_activities WHERE subject = 'Call'")).id;
  ok(await owner.post(`/api/admin/crm/activities/${actId}/complete`).send({}));
  ok(await owner.patch(`/api/admin/crm/leads/${lead.id}`).send({ nextFollowUp: "2099-01-01" }));
  await expectCounts({ crm: 0 });

  ok(await owner.post("/api/admin/procurement/suppliers").send({ code: "SUP-A", name: "Supplier A", country: "CN", currency: "USD" }));
  const sup = await db.one("SELECT id FROM suppliers WHERE code = 'SUP-A'");
  ok(await owner.post("/api/admin/procurement/purchase-orders").send({ supplierId: sup.id, warehouseId: whId, lines: [{ sku: "T-ATT-1", qty: 10, unitCost: "12.34" }] }));
  await expectCounts({ procurement: 1 });
  const po = await db.one("SELECT id FROM purchase_orders");
  ok(await owner.post(`/api/admin/procurement/purchase-orders/${po.id}/cancel`).send({ reason: "Not needed" }));
  await expectCounts({ procurement: 0 });
});

test("each role gets only its own sections; customers and visitors get nothing", async () => {
  const support = await agentFor(server, await createUser("support_manager"));
  assert.deepEqual(Object.keys(await counts(support)).sort(), ["enquiries", "orders", "returns", "shipping", "tickets", "universityEnrollments", "universityRetakes"]);
  const inv = await agentFor(server, await createUser("inventory_manager"));
  assert.equal("orders" in (await counts(inv)), false);
  assert.equal((await buyer.get("/api/admin/attention")).status, 403);
  assert.equal((await request(server).get("/api/admin/attention")).status, 401);
});
