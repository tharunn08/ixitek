// Import the transceiver CSV from the command line.
//
//   npm run import:transceivers -- <file.csv>            preview only
//   npm run import:transceivers -- <file.csv> --apply    write to the database
const fs = require("fs");
const db = require("../../../core/db.js");
const svc = require("./service.js");

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!file) throw new Error("Usage: npm run import:transceivers -- <file.csv> [--apply]");
  const buffer = fs.readFileSync(file);
  const apply = process.argv.includes("--apply");
  const s = apply ? await svc.importFile(buffer) : await svc.preview(buffer);
  console.log(`${apply ? "Imported" : "Preview"}: ${s.total} rows in ${s.ranges.length} ranges. ${s.create} new, ${s.update} changed, ${s.unchanged} unchanged, ${s.invalid} invalid.`);
  for (const r of s.ranges) console.log(`  ${r.name}: ${r.products}`);
  for (const e of s.errors) console.log(`  Row ${e.row}: ${e.errors.join("; ")}`);
  if (s.missingFromFile.length) console.log(`Kept, but not in this file: ${s.missingFromFile.join("; ")}`);
  if (!apply) console.log("Nothing was written. Add --apply to import.");
}

main()
  .then(() => 0)
  .catch((err) => (console.error(err.message, err.details ? JSON.stringify(err.details, null, 1) : ""), 1))
  .then(async (code) => {
    await db.close().catch(() => {});
    process.exit(code);
  });
