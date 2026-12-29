// AdminShell — sidebar layout for the admin modules (catalog, pricing,
// inventory, audit). Navigation entries appear only for users whose role
// grants the permission; the server enforces the same rules on every call.
import { Suspense, useEffect, useState } from "react";
import { NavLink, Outlet, Link, useLocation } from "react-router-dom";
import Logo from "../ui/Logo.jsx";
import { Icon } from "../../lib/icons.jsx";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { useNeedsAction } from "../../lib/useNeedsAction.js";
import NeedsActionDot from "./NeedsActionDot.jsx";
import UploadTray from "./university/UploadTray.jsx";

// `todo` = [section key from /api/admin/attention, what is waiting there].
const NAV = [
  { section: "Overview", items: [{ to: "/admin", label: "Enquiries & users", icon: "Inbox", perm: "admin.access", end: true, todo: ["enquiries", "new"] }] },
  {
    section: "Sales & orders",
    items: [
      { to: "/admin/orders", label: "Orders", icon: "ShoppingCart", perm: "orders.read", todo: ["orders", "to process"] },
      { to: "/admin/rfqs", label: "RFQs", icon: "ClipboardList", perm: "rfq.manage", todo: ["rfqs", "to review"] },
      { to: "/admin/quotes", label: "Quotations", icon: "FileText", perm: "quotes.manage", todo: ["quotes", "in draft, not sent"] },
      { to: "/admin/crm", label: "CRM", icon: "Handshake", perm: "crm.manage", todo: ["crm", "due for follow-up"] },
      { to: "/admin/companies", label: "Companies", icon: "Building2", perm: "users.read", todo: ["companies", "waiting for approval"] },
    ],
  },
  {
    section: "Fulfilment & service",
    items: [
      { to: "/admin/shipping", label: "Shipping", icon: "Truck", perm: "orders.read", todo: ["shipping", "to ship"] },
      { to: "/admin/returns", label: "Returns", icon: "RotateCcw", perm: "support.manage", todo: ["returns", "to handle"] },
      { to: "/admin/tickets", label: "Support tickets", icon: "Headset", perm: "support.manage", todo: ["tickets", "waiting for our reply"] },
      { to: "/admin/procurement", label: "Procurement", icon: "Factory", perm: "procurement.manage", todo: ["procurement", "to send or pay"] },
    ],
  },
  { section: "Finance", items: [{ to: "/admin/finance", label: "Payments, invoices & email", icon: "Wallet", perm: ["finance.read", "email.manage"] }] },
  {
    section: "Catalog",
    items: [
      { to: "/admin/catalog/products", label: "Products", icon: "Package", perm: "catalog.read" },
      { to: "/admin/catalog/transceivers", label: "Transceivers", icon: "Zap", perm: "catalog.read" },
      { to: "/admin/catalog/import", label: "Import catalog", icon: "FileSpreadsheet", perm: "catalog.import" },
      { to: "/admin/catalog/quality", label: "Data quality", icon: "ClipboardCheck", perm: "catalog.read" },
    ],
  },
  {
    section: "Ixitek University",
    items: [
      { to: "/admin/university", label: "University overview", icon: "GraduationCap", perm: "university.read", end: true },
      { to: "/admin/university/courses", label: "Course management", icon: "BookOpen", perm: "university.read" },
      { to: "/admin/university/modules", label: "Module management", icon: "Layers", perm: "university.read" },
      { to: "/admin/university/lessons", label: "Lesson management", icon: "PlayCircle", perm: "university.read" },
      { to: "/admin/university/videos", label: "Video library", icon: "Film", perm: "university.read", todo: ["universityVideos", "failed"] },
      { to: "/admin/university/exams", label: "Exam & question bank", icon: "ListChecks", perm: "university.content" },
      { to: "/admin/university/students", label: "Student management", icon: "Users", perm: "university.read" },
      { to: "/admin/university/enrollments", label: "Enrollment management", icon: "UserPlus", perm: "university.read", todo: ["universityEnrollments", "to activate"] },
      { to: "/admin/university/retakes", label: "Retake requests", icon: "RotateCcw", perm: "university.read", todo: ["universityRetakes", "to decide"] },
      { to: "/admin/university/certificates", label: "Certificates", icon: "Award", perm: "university.read" },
      { to: "/admin/university/reports", label: "Reports & analytics", icon: "BarChart3", perm: "university.read" },
      { to: "/admin/university/settings", label: "University settings", icon: "Settings2", perm: "university.read" },
      { to: "/admin/university/activity", label: "Activity logs", icon: "ScrollText", perm: "university.read" },
    ],
  },
  {
    section: "Commercial",
    items: [
      { to: "/admin/pricing", label: "Pricing & margins", icon: "Percent", perm: "pricing.read_cost" },
      { to: "/admin/international", label: "International commerce", icon: "Globe2", perm: "intl.read" },
    ],
  },
  {
    section: "Inventory",
    items: [
      { to: "/admin/inventory", label: "Stock levels", icon: "Boxes", perm: "inventory.read", end: true },
      { to: "/admin/inventory/movements", label: "Stock movements", icon: "History", perm: "inventory.read" },
      { to: "/admin/inventory/warehouses", label: "Warehouses", icon: "Warehouse", perm: "inventory.read" },
    ],
  },
  {
    section: "System",
    items: [
      { to: "/admin/monitoring", label: "Monitoring", icon: "Activity", perm: "monitoring.read" },
      { to: "/admin/audit", label: "Audit log", icon: "ScrollText", perm: "audit.read" },
    ],
  },
];

export default function AdminShell() {
  const { session, logout, can } = useAdminAuth();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const waiting = useNeedsAction();
  useEffect(() => setOpen(false), [location.pathname]);
  // The menu is longer than the screen: keep the current page's entry visible.
  useEffect(() => {
    document.querySelector('aside a[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [location.pathname, open]);

  const nav = (
    <nav aria-label="Admin" className="flex flex-col gap-5 px-3 py-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => (Array.isArray(i.perm) ? i.perm.some((p) => can(p)) : can(i.perm)));
        if (!items.length) return null;
        return (
          <div key={g.section}>
            <div className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-400">{g.section}</div>
            <ul className="flex flex-col gap-0.5">
              {items.map((i) => (
                <li key={i.to}>
                  <NavLink
                    to={i.to}
                    end={i.end}
                    className={({ isActive }) =>
                      `focus-ring flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-semibold transition-colors ${isActive ? "bg-brand-600 text-white" : "text-ink-600 hover:bg-ink-100 hover:text-ink-900"}`
                    }
                  >
                    <Icon name={i.icon} className="h-4 w-4 shrink-0" />
                    {i.label}
                    {i.todo && <NeedsActionDot show={waiting[i.todo[0]] > 0} label={`Needs action: ${waiting[i.todo[0]]} ${i.todo[1]}`} className="ml-auto" />}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-ink-50/70">
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-3 border-b border-ink-100 bg-white px-4">
        <div className="flex items-center gap-3">
          <button className="focus-ring relative rounded-lg p-1.5 text-ink-600 hover:bg-ink-100 lg:hidden" onClick={() => setOpen((v) => !v)} aria-label="Toggle navigation">
            <Icon name="Menu" className="h-5 w-5" />
            <NeedsActionDot show={Object.values(waiting).some((n) => n > 0)} label="Some sections need action" className="absolute right-0.5 top-0.5" />
          </button>
          <Logo className="scale-90" />
          <span className="hidden text-xs font-semibold uppercase tracking-wide text-ink-400 sm:inline">Admin</span>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/" className="focus-ring hidden items-center gap-1.5 rounded-lg border border-ink-200 px-3 py-1.5 text-xs font-semibold text-ink-600 hover:text-brand-700 sm:inline-flex">
            <Icon name="ExternalLink" className="h-3.5 w-3.5" /> View site
          </Link>
          <span className="hidden items-center gap-1.5 rounded-lg bg-ink-100 px-2.5 py-1.5 text-xs font-semibold text-ink-700 md:inline-flex">
            <Icon name="User" className="h-3.5 w-3.5" /> {session?.name} · <span className="font-medium text-ink-500">{session?.role?.replace(/_/g, " ")}</span>
          </span>
          <button onClick={logout} className="focus-ring inline-flex items-center gap-1.5 rounded-lg bg-ink-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-ink-800">
            <Icon name="LogOut" className="h-3.5 w-3.5" /> Logout
          </button>
        </div>
      </header>
      <div className="flex">
        <aside className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-60 shrink-0 overflow-y-auto border-r border-ink-100 bg-white lg:block">{nav}</aside>
        {open && (
          <div className="fixed inset-0 top-14 z-30 lg:hidden">
            <div className="absolute inset-0 bg-ink-950/30" onClick={() => setOpen(false)} />
            <aside className="relative h-full w-64 overflow-y-auto bg-white shadow-xl">{nav}</aside>
          </div>
        )}
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <Suspense fallback={<div className="h-64 animate-pulse rounded-xl bg-white" aria-busy="true" />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
      <UploadTray />
    </div>
  );
}
