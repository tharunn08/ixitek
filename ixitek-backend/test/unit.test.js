const { test } = require("node:test");
const assert = require("node:assert");
const { applyRule } = require("../src/modules/pricing/pricingService.js");
const { parseAttributes, nameFromDescription } = require("../src/modules/catalog/attributeParser.js");
const { validateRow } = require("../src/modules/import/importService.js");
const { D, toDb } = require("../src/core/money.js");

test("pricing: user examples (cost + margin)", () => {
  assert.equal(applyRule("65", { margin_pct: "30", fixed_markup_usd: "0", rounding_step: "0.01" }).toFixed(2), "84.50");
  assert.equal(applyRule("100", { margin_pct: "25", fixed_markup_usd: "0", rounding_step: "0.01" }).toFixed(2), "125.00");
});

test("pricing: fixed markup, rounding step, no float drift", () => {
  assert.equal(applyRule("4.1262", { margin_pct: "35", fixed_markup_usd: "0.50", rounding_step: "0.05" }).toFixed(2), "6.05");
  assert.equal(applyRule("0.1", { margin_pct: "0", fixed_markup_usd: "0.2", rounding_step: "0.01" }).toFixed(2), "0.30");
  assert.equal(D("0.1").plus("0.2").toString(), "0.3");
  assert.equal(toDb("5.053999999999999"), "5.0540");
});

test("attributes: parsed only when stated", () => {
  const a = parseAttributes("Ixitek fiber cable, LC-LC Duplex OM4, 2.0mm Magenta, 0.5m").attributes;
  assert.equal(a.connector.text, "LC-LC");
  assert.equal(a.fiber_type.text, "OM4");
  assert.equal(a.length_m.number, 0.5);
  assert.equal(a.color.text, "Magenta");
  assert.equal(a.data_rate, undefined, "no data rate is invented");
  const cat = parseAttributes("CAT6 Rated Patch Cord, Snagfree boot with labels, 3FT. XX=(BL=Blue, GN=Green)");
  assert.equal(cat.attributes.length_label.text, "3 ft");
  assert.equal(cat.attributes.color, undefined, "colour placeholder is not guessed");
  const cassette = parseAttributes("EXO Cassette: 3x12F MTP with 3 Grey Adapter to 12 LC Duplex Aqua Adapter MM OM4").attributes;
  assert.equal(cassette.color, undefined);
  assert.equal(nameFromDescription("Ixitek fiber cable, LC-LC Duplex OM3, 2.0mm Aqua, 1m"), "LC-LC Duplex OM3, 2.0mm Aqua, 1m");
});

test("import validation: errors, warnings, SKU never altered", () => {
  const ok = validateRow({ sheet: "LC", rowNumber: 3, sku: "99IL6499IL50-4020-0", description: "Adaptor", fob: 8.12, exw: 6.5, imageUrl: null, category: "MPO12" });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.data.sku, "99IL6499IL50-4020-0");
  assert.ok(ok.warnings.some((w) => w.includes("prefix twice")));
  assert.ok(ok.warnings.some((w) => w.includes("No image")));
  const bad = validateRow({ sku: "", description: "", fob: "abc", exw: -1, category: "LC" });
  assert.ok(bad.errors.length >= 3);
  const noValue = validateRow({ sku: "X-1", description: "d", fob: null, exw: null, imageUrl: "#VALUE!", category: "LC" });
  assert.ok(noValue.warnings.some((w) => w.includes("Request a Quote")));
  assert.equal(noValue.data.imageUrl, null);
});

test("storage folder: survives releases without STORAGE_DIR when backups are outside the app", () => {
  const { storageDir } = require("../src/core/config.js");
  const root = "/home/u1/domains/site.com/hbuilds/versions/abc/nodejs/ixitek-backend";
  const inApp = `${root}/data/storage`;
  const prod = { NODE_ENV: "production", BACKUP_DIR: "/home/u1/domains/site.com/site-backups" };
  const empty = () => false;
  assert.deepEqual(storageDir(prod, root, empty), { dir: "/home/u1/domains/site.com/ixitek-storage", source: "BACKUP_DIR" });
  assert.deepEqual(storageDir({ ...prod, STORAGE_DIR: "/data/files" }, root, empty), { dir: "/data/files", source: "STORAGE_DIR" });
  assert.equal(storageDir({ ...prod, NODE_ENV: "development" }, root, empty).dir, inApp);
  assert.equal(storageDir({ NODE_ENV: "production" }, root, empty).dir, inApp, "no backup folder");
  assert.equal(storageDir(prod, root, () => true).dir, inApp, "existing files are never orphaned");
  assert.equal(storageDir({ ...prod, BACKUP_DIR: "./data/backups" }, root, empty).dir, inApp, "backups inside the app");
  assert.equal(storageDir({ ...prod, BACKUP_DIR: "/home/u1/domains/site.com/public_html/backups" }, root, empty).dir, inApp, "never in a public web folder");
  assert.equal(storageDir({ ...prod, BACKUP_DIR: "/backups" }, root, empty).dir, inApp, "never in the file system root");
});
