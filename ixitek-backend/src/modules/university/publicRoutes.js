// /api/university — public catalogue, registration and the learner's own
// courses, lessons, playback, exams and certificates.
const express = require("express");
const rateLimit = require("express-rate-limit");
const User = require("../../models/User.js");
const { ah, notFound } = require("../../core/errors.js");
const { requireAuth, optionalAuth, issueSession } = require("../../middleware/auth.js");
const { permissionsFor, can } = require("../../core/rbac.js");
const { one } = require("../../core/db.js");
const storage = require("../../core/storage.js");
const files = require("./content/files.js");
const views = require("./learning/views.js");
const students = require("./learning/students.js");
const progress = require("./learning/progress.js");
const exams = require("./learning/exams.js");
const certificates = require("./learning/certificates.js");

const router = express.Router();
const limit = (windowMs, max, error) => rateLimit({ windowMs, limit: max, standardHeaders: true, legacyHeaders: false, message: { error, code: "RATE_LIMITED" }, skip: () => process.env.NODE_ENV === "test" });
const registerLimit = limit(60 * 60 * 1000, 30, "Too many registrations from this connection. Please try again later.");
const checkLimit = limit(60 * 1000, 60, "Too many checks. Please wait a minute.");

router.use("/stream", require("./streamRoutes.js"));

router.get("/courses", optionalAuth, ah(async (req, res) => res.json(await views.catalogue(req.user))));
router.get("/courses/:slug", optionalAuth, ah(async (req, res) => res.json({ course: await views.coursePage(req.params.slug, req.user) })));
router.get("/images/:id", ah(async (req, res, next) => {
  const f = /^\d+$/.test(req.params.id) ? await files.find(req.params.id) : null;
  if (!f || f.purpose !== "university_image" || !(await views.isPublicImage(f.id))) throw notFound("Image not found.");
  files.send(res, next, f, { cache: "public, max-age=86400" });
}));

// Public certificate check (number or QR code). No contact details.
router.get("/certificates/:no", checkLimit, ah(async (req, res) => res.json({ certificate: await certificates.verify(req.params.no) })));
router.get("/certificates/:no/qr.svg", checkLimit, ah(async (req, res) => {
  const c = await certificates.byNo(req.params.no);
  res.set("Cache-Control", "public, max-age=86400").type("image/svg+xml").send(await certificates.qrSvg(c.certificateNo));
}));
router.get("/certificates/:no/pdf", requireAuth, ah(async (req, res) => {
  const c = await certificates.byNo(req.params.no);
  const mine = await one("SELECT id FROM uni_students WHERE user_id = :u AND id = :s", { u: req.user.id, s: c.studentId });
  if (!mine && !(await can(req.user, "university.read"))) throw notFound("No certificate has this number.");
  res.set({ "Content-Type": "application/pdf", "Content-Disposition": `${req.query.view ? "inline" : "attachment"}; filename="${c.certificateNo}.pdf"`, "Cache-Control": "private, no-store" }).send(await certificates.pdf(c));
}));

// Registration works signed in (adds the learner profile to the account) or signed out (creates the account too).
router.post("/register", registerLimit, optionalAuth, ah(async (req, res) => {
  const created = await students.register(req.body, { user: req.user, req });
  if (req.user) return res.status(201).json({ me: await views.me(req.user) });
  const user = await User.findById(created.id);
  const { csrf } = issueSession(res, user, { remember: true });
  res.status(201).json({ me: await views.me(user), user: User.toPublicJSON(user), permissions: [...(await permissionsFor(user.role))].sort(), csrfToken: csrf });
}));

router.use(requireAuth);
router.use((req, res, next) => (res.set("Cache-Control", "private, no-store"), next()));
router.get("/me", ah(async (req, res) => res.json({ me: await views.me(req.user) })));
router.post("/courses/:slug/certificate", ah(async (req, res) => (await students.chooseTrack(req.user, req.params.slug, req.body?.certificate), res.json({ course: await views.learnerCourse(req.user, req.params.slug) }))));
router.post("/courses/:slug/enroll", ah(async (req, res) => res.status(201).json(await students.enroll(req.user, req.params.slug))));

router.get("/learn/:slug", ah(async (req, res) => res.json({ course: await views.learnerCourse(req.user, req.params.slug) })));
router.post("/lessons/:id/open", ah(async (req, res) => res.json({ lesson: await views.lessonView(req.user, req.params.id) })));
router.get("/lessons/:id/poster", ah(async (req, res, next) => {
  const key = await views.posterKey(req.user, req.params.id);
  res.set({ "Content-Type": key.endsWith(".webp") ? "image/webp" : key.endsWith(".png") ? "image/png" : "image/jpeg", "Cache-Control": "private, max-age=300" });
  storage.driver().stream(key).on("error", next).pipe(res);
}));
router.get("/lessons/:id/resources/:rid", ah(async (req, res, next) => {
  const f = await files.find(await views.resourceFile(req.user, req.params.id, req.params.rid));
  if (!f) throw notFound("Download not found.");
  files.send(res, next, f, { download: true });
}));

router.post("/lessons/:id/playback", ah(async (req, res) => res.status(201).json(await progress.startPlayback(req.user, req.params.id, req))));
router.post("/playback/:sid/heartbeat", ah(async (req, res) => res.json(await progress.heartbeat(req.user, req.params.sid, req.body || {}, req))));
router.post("/playback/:sid/end", ah(async (req, res) => {
  if (Array.isArray(req.body?.ranges) && req.body.ranges.length) await progress.heartbeat(req.user, req.params.sid, req.body, req).catch(() => {});
  await progress.endPlayback(req.user, req.params.sid);
  res.json({ ok: true });
}));

router.post("/lessons/:id/exam", ah(async (req, res) => res.status(201).json(await exams.start(req.user, req.params.id, req))));
router.get("/attempts/:id", ah(async (req, res) => res.json(await exams.result(req.user, req.params.id))));
router.put("/attempts/:id/answers", ah(async (req, res) => res.json(await exams.saveAnswers(req.user, req.params.id, req.body?.answers))));
router.post("/attempts/:id/submit", ah(async (req, res) => res.json(await exams.submit(req.user, req.params.id, req.body?.answers))));
router.post("/lessons/:id/retake", ah(async (req, res) => res.status(201).json(await exams.requestRetake(req.user, req.params.id, req.body?.note))));

module.exports = router;
