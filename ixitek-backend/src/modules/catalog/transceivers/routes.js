// /api/admin/catalog/transceivers — transceiver import, confirmation and publishing (staff only).
const express = require("express");
const multer = require("multer");
const { requireAuth } = require("../../../middleware/auth.js");
const { requirePermission } = require("../../../core/rbac.js");
const { ah, badRequest } = require("../../../core/errors.js");
const svc = require("./service.js");

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => (/\.csv$/i.test(file.originalname) ? cb(null, true) : cb(badRequest("Upload a .csv file."))),
});

router.use(requireAuth, requirePermission("admin.access", "catalog.read"));

router.get("/", ah(async (req, res) => res.json(await svc.overview())));

// Step 1: what would change. Step 2 (/import): apply it.
router.post(
  "/preview",
  requirePermission("catalog.import"),
  upload.single("file"),
  ah(async (req, res) => {
    if (!req.file) throw badRequest("Attach the transceiver CSV.");
    res.json({ summary: await svc.preview(req.file.buffer) });
  })
);
router.post(
  "/import",
  requirePermission("catalog.import"),
  upload.single("file"),
  ah(async (req, res) => {
    if (!req.file) throw badRequest("Attach the transceiver CSV.");
    res.status(201).json({ summary: await svc.importFile(req.file.buffer, { user: req.user, req }) });
  })
);

router.post("/publish-ready", requirePermission("catalog.write"), ah(async (req, res) => res.json(await svc.publishReady({ req }))));

router.post("/publish-enquiry-only", requirePermission("catalog.write"), ah(async (req, res) => res.json(await svc.publishEnquiryOnly({ ids: req.body.ids, note: req.body.note, req }))));

router.get("/:id/confirmations", ah(async (req, res) => res.json({ confirmations: await svc.confirmationsFor(req.params.id) })));
router.put(
  "/:id/confirmations/:field",
  requirePermission("catalog.write"),
  ah(async (req, res) => {
    await svc.confirmField(req.params.id, String(req.params.field), { value: req.body.value, reason: req.body.reason }, { user: req.user, req });
    res.json({ confirmations: await svc.confirmationsFor(req.params.id) });
  })
);

module.exports = router;
