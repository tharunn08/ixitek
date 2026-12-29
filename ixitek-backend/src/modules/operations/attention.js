// attention.js — how many records in each admin section are waiting for staff.
// Drives the reminder dots in the admin navigation. Only states a team member
// can clear are counted; anything waiting for the customer is left out, so a
// section with nothing to do shows no dot.
const { one } = require("../../core/db.js");
const { can } = require("../../core/rbac.js");
const { TO_SHIP_SQL } = require("./shipmentService.js");

const SECTIONS = {
  enquiries: { perm: "enquiries.read", sql: "SELECT COUNT(*) FROM enquiries WHERE deleted_at IS NULL AND status = 'new'" },
  // To process, to record a bank transfer for, or returned with money still to refund.
  // Unpaid card orders wait for the customer; `pending_approval` waits for the customer's own approver.
  orders: {
    perm: "orders.read",
    sql: `SELECT COUNT(*) FROM orders WHERE status IN ('confirmed','processing','packed')
             OR (status = 'pending_payment' AND payment_method = 'bank_transfer')
             OR (status = 'returned' AND amount_paid > amount_refunded)`,
  },
  rfqs: { perm: "rfq.manage", sql: "SELECT COUNT(*) FROM rfqs WHERE status IN ('submitted','under_review')" },
  quotes: { perm: "quotes.manage", sql: "SELECT COUNT(*) FROM quotes WHERE status = 'draft'" },
  // Due today or overdue, for this team member or not assigned to anyone.
  crm: {
    perm: "crm.manage",
    sql: `SELECT (SELECT COUNT(*) FROM crm_activities WHERE completed_at IS NULL AND due_at <= CURRENT_TIMESTAMP(3) AND (owner_id = :me OR owner_id IS NULL))
               + (SELECT COUNT(*) FROM crm_leads WHERE deleted_at IS NULL AND stage NOT IN ('won','lost') AND next_follow_up <= CURRENT_DATE() AND (owner_id = :me OR owner_id IS NULL))`,
  },
  companies: { perm: "users.read", sql: "SELECT COUNT(*) FROM companies WHERE deleted_at IS NULL AND status = 'pending'" },
  shipping: { perm: "orders.read", sql: `SELECT (SELECT COUNT(*) ${TO_SHIP_SQL}) + (SELECT COUNT(*) FROM shipments WHERE status = 'exception')` },
  returns: { perm: "support.manage", sql: "SELECT COUNT(*) FROM rmas WHERE status IN ('requested','approved','received','inspected')" },
  tickets: { perm: "support.manage", sql: "SELECT COUNT(*) FROM tickets WHERE status IN ('open','pending_internal')" },
  procurement: {
    perm: "procurement.manage",
    sql: `SELECT (SELECT COUNT(*) FROM purchase_orders WHERE status = 'draft')
               + (SELECT COUNT(*) FROM supplier_invoices WHERE status = 'unpaid' AND due_date <= CURRENT_DATE())`,
  },
  universityRetakes: { perm: "university.students", sql: "SELECT COUNT(*) FROM uni_retake_requests WHERE status = 'pending'" },
  universityEnrollments: { perm: "university.students", sql: "SELECT COUNT(*) FROM uni_enrollments WHERE status = 'pending'" },
  universityVideos: {
    perm: "university.content",
    sql: "SELECT COUNT(*) FROM uni_videos v JOIN uni_video_versions c ON c.id = v.current_version_id WHERE v.deleted_at IS NULL AND v.status <> 'archived' AND (c.upload_status = 'failed' OR c.processing_status = 'failed')",
  },
};

/** { orders: 3, companies: 0, … } — only the sections this user may open. */
async function countsFor(user) {
  const keys = [];
  for (const [key, s] of Object.entries(SECTIONS)) if (await can(user, s.perm)) keys.push(key);
  if (!keys.length) return {};
  const row = await one(`SELECT ${keys.map((k) => `(${SECTIONS[k].sql}) AS ${k}`).join(", ")}`, { me: user.id });
  return Object.fromEntries(keys.map((k) => [k, Number(row[k])]));
}

module.exports = { countsFor };
