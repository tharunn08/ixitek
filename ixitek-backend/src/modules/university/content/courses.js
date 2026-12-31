// courses.js — editing the working copies: courses, modules, lessons,
// resources, exams and the question bank. Nothing here is visible to
// learners until it is published (publishing.js).
const { query, queryText, one, tx, json } = require("../../../core/db.js");
const { badRequest, conflict, notFound } = require("../../../core/errors.js");
const { str, idOf, list, invalid, intOrNull, row, log, nextOrder, applyOrder } = require("./common.js");
const publishing = require("./publishing.js");
const options = require("../options.js");

const s = (v) => (v === null || v === undefined ? null : String(v));
const iso = (d) => (d ? new Date(d).toISOString() : null);

// ── Courses ──
function slugify(t) {
  return str(t, 150).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120) || "course";
}
async function freeSlug(base, exceptId, conn) {
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!(await one("SELECT id FROM uni_courses WHERE slug = :s AND id <> :id", { s: slug, id: exceptId || 0 }, conn))) return slug;
  }
}
const DIFFICULTY = ["beginner", "intermediate", "advanced"];

async function cleanCourse(body, cur = {}) {
  const pick = (k, d) => (body[k] === undefined ? d : body[k]);
  const title = str(pick("title", cur.title), 200);
  if (!title) throw invalid("title", "Enter the course name.");
  const difficulty = pick("difficulty", cur.difficulty || "beginner");
  if (!DIFFICULTY.includes(difficulty)) throw invalid("difficulty", "Choose a difficulty.");
  const access = pick("accessType", cur.access_type || "free");
  if (!["free", "paid"].includes(access)) throw invalid("accessType", "Choose free or paid.");
  let amount = access === "paid" ? pick("priceAmount", cur.price_amount) : null;
  if (amount === "" || amount === undefined) amount = null;
  if (amount !== null && !(/^\d{1,8}(\.\d{1,2})?$/.test(String(amount)) && Number(amount) > 0)) throw invalid("priceAmount", "Enter a price above 0, for example 4999 or 4999.00.");
  const currency = access === "paid" ? str(pick("priceCurrency", cur.price_currency || "INR"), 3).toUpperCase() : null;
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw invalid("priceCurrency", "Use a 3-letter currency code.");
  return {
    title, summary: str(pick("summary", cur.summary), 500), description: str(pick("description", cur.description), 20000), objectives: list(pick("objectives", json(cur.objectives_json, []))),
    category: str(pick("category", cur.category), 100), difficulty, accessType: access, priceAmount: amount === null ? null : String(amount), priceCurrency: currency,
    estimatedMinutes: intOrNull(pick("estimatedMinutes", cur.estimated_minutes), "estimatedMinutes", "Estimated duration", 1, 100000),
    moreComing: Boolean(pick("moreComing", cur.more_coming)), certificates: cleanCertificates(pick("certificates", json(cur.certificates_json, [])), json(cur.certificates_json, [])),
  };
}
/** [{ key, title }]. A key stays the same when the title changes, so lessons and learners keep their certificate. */
function cleanCertificates(input, cur) {
  const known = new Set((cur || []).map((c) => c.key));
  const out = [];
  for (const c of Array.isArray(input) ? input : []) {
    const title = str(c && c.title, 200);
    if (!title) continue;
    if (out.some((x) => x.title.toLowerCase() === title.toLowerCase())) throw invalid("certificates", `“${title}” is listed twice.`);
    let key = c.key && (known.has(c.key) || /^[a-z0-9-]{1,40}$/.test(c.key)) ? String(c.key) : slugify(title).slice(0, 36);
    for (let i = 2; out.some((x) => x.key === key) || (key !== c.key && known.has(key)); i++) key = `${slugify(title).slice(0, 36)}-${i}`;
    out.push({ key, title });
  }
  if (out.length > 6) throw invalid("certificates", "A course can have at most 6 certificates.");
  return out;
}
const cleanTracks = (v) => {
  const t = [...new Set((Array.isArray(v) ? v : []).filter((k) => /^[a-z0-9-]{1,40}$/.test(String(k))).map(String))];
  return t.length ? t : null;
};
const asJson = (v) => (v && v.length ? JSON.stringify(v) : null);

async function createCourse(body, ctx) {
  const c = await cleanCourse(body);
  return tx(async (conn) => {
    const slug = await freeSlug(slugify(body.slug || c.title), null, conn);
    const r = await query(
      `INSERT INTO uni_courses (slug, title, summary, description, objectives_json, category, difficulty, access_type, price_amount, price_currency, estimated_minutes, sort_order, created_by, updated_by)
       VALUES (:slug, :t, :s, :d, :o, :c, :df, :a, :pa, :pc, :m, :so, :u, :u)`,
      { slug, t: c.title, s: c.summary, d: c.description || null, o: JSON.stringify(c.objectives), c: c.category, df: c.difficulty, a: c.accessType, pa: c.priceAmount, pc: c.priceCurrency, m: c.estimatedMinutes, so: await nextOrder("uni_courses", "", {}, conn), u: ctx.user.id }, conn
    );
    await log(ctx, "course.created", "course", r.insertId, { after: { title: c.title } }, conn);
    return String(r.insertId);
  });
}

/** A prerequisite chain must never lead back to the course itself. */
async function setPrerequisites(conn, courseId, ids) {
  const want = [...new Set((ids || []).map(idOf).filter(Boolean))];
  if (want.includes(String(courseId))) throw invalid("prerequisites", "A course cannot require itself.");
  const edges = await query("SELECT course_id, requires_course_id FROM uni_course_prerequisites WHERE course_id <> :id", { id: courseId }, conn);
  const next = new Map();
  for (const e of edges) next.set(String(e.course_id), [...(next.get(String(e.course_id)) || []), String(e.requires_course_id)]);
  const stack = [...want];
  const seen = new Set();
  while (stack.length) {
    const x = stack.pop();
    if (x === String(courseId)) throw invalid("prerequisites", "These prerequisites go round in a circle: one of them already requires this course.");
    if (seen.has(x)) continue;
    seen.add(x);
    stack.push(...(next.get(x) || []));
  }
  await query("DELETE FROM uni_course_prerequisites WHERE course_id = :id", { id: courseId }, conn);
  for (const p of want) {
    await row("course", p, conn);
    await query("INSERT INTO uni_course_prerequisites (course_id, requires_course_id) VALUES (:c, :p)", { c: courseId, p }, conn);
  }
}

async function updateCourse(id, body, ctx) {
  return tx(async (conn) => {
    const cur = await row("course", id, conn, { lock: true });
    const c = await cleanCourse(body, cur);
    // The public address follows the title until the first publication, then never changes.
    const auto = new RegExp(`^${slugify(cur.title)}(-\\d+)?$`).test(cur.slug);
    const slug = cur.published_version_id ? cur.slug : body.slug ? await freeSlug(slugify(body.slug), cur.id, conn) : auto && c.title !== cur.title ? await freeSlug(slugify(c.title), cur.id, conn) : cur.slug;
    await query(
      `UPDATE uni_courses SET slug = :slug, title = :t, summary = :s, description = :d, objectives_json = :o, category = :c, difficulty = :df, access_type = :a, price_amount = :pa, price_currency = :pc, estimated_minutes = :m, more_coming = :mc, certificates_json = :cj, updated_by = :u WHERE id = :id`,
      { slug, t: c.title, s: c.summary, d: c.description || null, o: JSON.stringify(c.objectives), c: c.category, df: c.difficulty, a: c.accessType, pa: c.priceAmount, pc: c.priceCurrency, m: c.estimatedMinutes, mc: c.moreComing ? 1 : 0, cj: asJson(c.certificates), u: ctx.user.id, id: cur.id }, conn
    );
    if (body.prerequisites !== undefined) await setPrerequisites(conn, cur.id, body.prerequisites);
    const before = { title: cur.title, summary: cur.summary, category: cur.category, difficulty: cur.difficulty, accessType: cur.access_type, estimatedMinutes: cur.estimated_minutes, moreComing: Boolean(cur.more_coming), certificates: json(cur.certificates_json, []).map((x) => x.title) };
    await log(ctx, "course.updated", "course", cur.id, { before, after: { title: c.title, summary: c.summary, category: c.category, difficulty: c.difficulty, accessType: c.accessType, estimatedMinutes: c.estimatedMinutes, moreComing: c.moreComing, certificates: c.certificates.map((x) => x.title) } }, conn);
  });
}
async function setCourseImage(id, kind, fileId, ctx) {
  const c = await row("course", id);
  const col = kind === "banner" ? "banner_file_id" : "thumb_file_id";
  await query(`UPDATE uni_courses SET ${col} = :f, updated_by = :u WHERE id = :id`, { f: fileId, u: ctx.user.id, id: c.id });
  await log(ctx, `course.${kind}_${fileId ? "changed" : "removed"}`, "course", c.id, { before: { fileId: s(c[col]) }, after: { fileId } });
}

async function reorder(type, parentId, ids, ctx) {
  const table = { course: "uni_courses", module: "uni_modules", lesson: "uni_lessons" }[type];
  const parent = { module: "course_id", lesson: "module_id" }[type];
  const want = (Array.isArray(ids) ? ids : []).map(idOf);
  if (!want.length || want.includes(null) || new Set(want).size !== want.length) throw badRequest("The new order is not valid. Reload the page and try again.");
  return tx(async (conn) => {
    if (parent) await row(type === "module" ? "course" : "module", parentId, conn, { lock: true });
    const have = (await query(`SELECT id FROM ${table}${parent ? ` WHERE ${parent} = :p` : ""} ORDER BY sort_order, id FOR UPDATE`, parent ? { p: parentId } : {}, conn)).map((r) => String(r.id));
    if (want.some((x) => !have.includes(x))) throw conflict("Something was added or moved in the meantime. Reload the page and try again.");
    const full = [...want, ...have.filter((x) => !want.includes(x))];
    if (full.join() === have.join()) return { changed: false };
    await applyOrder(table, full, conn);
    await log(ctx, `${type}.reordered`, type === "course" ? "course" : type === "module" ? "course" : "module", parent ? parentId : "all", { before: { order: have }, after: { order: full } }, conn);
    return { changed: true };
  });
}

// ── Modules ──
function cleanModule(body, cur = {}) {
  const pick = (k, d) => (body[k] === undefined ? d : body[k]);
  const title = str(pick("title", cur.title), 200);
  if (!title) throw invalid("title", "Enter the module title.");
  return { title, description: str(pick("description", cur.description), 20000), objectives: list(pick("objectives", json(cur.objectives_json, []))) };
}
async function createModule(courseId, body, ctx) {
  const m = cleanModule(body);
  return tx(async (conn) => {
    const c = await row("course", courseId, conn, { lock: true });
    const r = await query("INSERT INTO uni_modules (course_id, title, description, objectives_json, sort_order, created_by, updated_by) VALUES (:c, :t, :d, :o, :n, :u, :u)", { c: c.id, t: m.title, d: m.description || null, o: JSON.stringify(m.objectives), n: await nextOrder("uni_modules", "course_id = :c", { c: c.id }, conn), u: ctx.user.id }, conn);
    await log(ctx, "module.created", "module", r.insertId, { after: { title: m.title, courseId: String(c.id) } }, conn);
    return String(r.insertId);
  });
}
async function updateModule(id, body, ctx) {
  return tx(async (conn) => {
    const cur = await row("module", id, conn, { lock: true });
    const m = cleanModule(body, cur);
    await query("UPDATE uni_modules SET title = :t, description = :d, objectives_json = :o, updated_by = :u WHERE id = :id", { t: m.title, d: m.description || null, o: JSON.stringify(m.objectives), u: ctx.user.id, id: cur.id }, conn);
    await log(ctx, "module.updated", "module", cur.id, { before: { title: cur.title, description: cur.description }, after: { title: m.title, description: m.description } }, conn);
  });
}

// ── Lessons ──
async function cleanLesson(body, cur = {}) {
  const pick = (k, d) => (body[k] === undefined ? d : body[k]);
  const title = str(pick("title", cur.title), 200);
  if (!title) throw invalid("title", "Enter the lesson title.");
  const rule = pick("completionRule", cur.completion_rule || "video_and_exam");
  if (!["video_and_exam", "video_only"].includes(rule)) throw invalid("completionRule", "Choose how the lesson is completed.");
  const def = cur.watch_percent || (await options.load()).watch_percent;
  return { title, description: str(pick("description", cur.description), 60000), completionRule: rule, watchPercent: intOrNull(pick("watchPercent", def), "watchPercent", "Watch requirement", 1, 100) || def, tracks: cleanTracks(pick("tracks", json(cur.tracks_json, null))) };
}
async function createLesson(moduleId, body, ctx) {
  const l = await cleanLesson(body);
  const { pass_percent: pass } = await options.load();
  return tx(async (conn) => {
    const m = await row("module", moduleId, conn, { lock: true });
    const r = await query("INSERT INTO uni_lessons (module_id, title, description, completion_rule, watch_percent, sort_order, created_by, updated_by) VALUES (:m, :t, :d, :c, :w, :n, :u, :u)", { m: m.id, t: l.title, d: l.description || null, c: l.completionRule, w: l.watchPercent, n: await nextOrder("uni_lessons", "module_id = :m", { m: m.id }, conn), u: ctx.user.id }, conn);
    await query("INSERT INTO uni_exams (lesson_id, pass_percent, updated_by) VALUES (:l, :p, :u)", { l: r.insertId, p: pass, u: ctx.user.id }, conn);
    await log(ctx, "lesson.created", "lesson", r.insertId, { after: { title: l.title, moduleId: String(m.id) } }, conn);
    return String(r.insertId);
  });
}
async function updateLesson(id, body, ctx) {
  return tx(async (conn) => {
    const cur = await row("lesson", id, conn, { lock: true });
    const l = await cleanLesson(body, cur);
    await query("UPDATE uni_lessons SET title = :t, description = :d, completion_rule = :c, watch_percent = :w, tracks_json = :tr, updated_by = :u WHERE id = :id", { t: l.title, d: l.description || null, c: l.completionRule, w: l.watchPercent, tr: asJson(l.tracks), u: ctx.user.id, id: cur.id }, conn);
    await log(ctx, "lesson.updated", "lesson", cur.id, { before: { title: cur.title, completionRule: cur.completion_rule, watchPercent: cur.watch_percent }, after: { title: l.title, completionRule: l.completionRule, watchPercent: l.watchPercent } }, conn);
  });
}
/** Move a lesson to another module of the same course (learner records follow the lesson). */
async function moveLesson(id, moduleId, ctx) {
  return tx(async (conn) => {
    const l = await row("lesson", id, conn, { lock: true });
    const from = await row("module", l.module_id, conn);
    const to = await row("module", moduleId, conn, { lock: true });
    if (String(from.course_id) !== String(to.course_id)) throw conflict("A lesson can only move inside its own course. Use “Duplicate course” to reuse it elsewhere.");
    if (String(from.id) === String(to.id)) return;
    await query("UPDATE uni_lessons SET module_id = :m, sort_order = :n, updated_by = :u WHERE id = :id", { m: to.id, n: await nextOrder("uni_lessons", "module_id = :m", { m: to.id }, conn), u: ctx.user.id, id: l.id }, conn);
    await log(ctx, "lesson.moved", "lesson", l.id, { before: { moduleId: String(from.id), module: from.title }, after: { moduleId: String(to.id), module: to.title } }, conn);
  });
}

// ── Resources ──
async function addResource(lessonId, { title, fileId }, ctx) {
  return tx(async (conn) => {
    const l = await row("lesson", lessonId, conn, { lock: true });
    const r = await query("INSERT INTO uni_lesson_resources (lesson_id, file_id, title, sort_order, created_by) VALUES (:l, :f, :t, :n, :u)", { l: l.id, f: fileId, t: str(title, 200) || "Download", n: await nextOrder("uni_lesson_resources", "lesson_id = :l", { l: l.id }, conn), u: ctx.user.id }, conn);
    await log(ctx, "lesson.resource_added", "lesson", l.id, { after: { title: str(title, 200) } }, conn);
    return String(r.insertId);
  });
}
async function updateResource(lessonId, id, body, ctx) {
  const r = await one("SELECT * FROM uni_lesson_resources WHERE id = :id AND lesson_id = :l AND removed_at IS NULL", { id: idOf(id), l: idOf(lessonId) });
  if (!r) throw notFound("Download not found.");
  const title = str(body.title, 200);
  if (!title) throw invalid("title", "Enter a name for this download.");
  await query("UPDATE uni_lesson_resources SET title = :t WHERE id = :id", { t: title, id: r.id });
  await log(ctx, "lesson.resource_updated", "lesson", r.lesson_id, { before: { title: r.title }, after: { title } });
}
/** Removed from the lesson, kept on disk: older published versions still refer to it. */
async function removeResource(lessonId, id, ctx) {
  const r = await one("SELECT * FROM uni_lesson_resources WHERE id = :id AND lesson_id = :l AND removed_at IS NULL", { id: idOf(id), l: idOf(lessonId) });
  if (!r) throw notFound("Download not found.");
  await query("UPDATE uni_lesson_resources SET removed_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { id: r.id });
  await log(ctx, "lesson.resource_removed", "lesson", r.lesson_id, { before: { title: r.title } });
}

// ── Exam and question bank ──
const examOf = async (lessonId, conn = null, lock = false) => {
  await row("lesson", lessonId, conn);
  return one(`SELECT * FROM uni_exams WHERE lesson_id = :l${lock ? " FOR UPDATE" : ""}`, { l: lessonId }, conn);
};
function cleanQuestion(body) {
  const question = str(body.question, 5000);
  const options_ = (Array.isArray(body.options) ? body.options : []).map((o) => str(o, 1000));
  const correct = Number(body.correct);
  const errors = {};
  if (!question) errors.question = "Enter the question.";
  if (options_.length !== 4 || options_.some((o) => !o)) errors.options = "Fill in all four answer options.";
  else if (new Set(options_.map((o) => o.toLowerCase())).size !== 4) errors.options = "Two answer options are the same.";
  if (!Number.isInteger(correct) || correct < 0 || correct > 3) errors.correct = "Mark the correct answer.";
  if (Object.keys(errors).length) throw require("../../../core/errors.js").validation(errors, Object.values(errors)[0]);
  return { question, options: options_, correct, explanation: str(body.explanation, 5000) };
}
async function updateExam(lessonId, body, ctx) {
  return tx(async (conn) => {
    const e = await examOf(lessonId, conn, true);
    const pick = (k, d) => (body[k] === undefined ? d : body[k]);
    const next = {
      questionCount: intOrNull(pick("questionCount", e.question_count), "questionCount", "Number of questions", 1, 200),
      durationMinutes: intOrNull(pick("durationMinutes", e.duration_minutes), "durationMinutes", "Exam time", 1, 600),
      passPercent: intOrNull(pick("passPercent", e.pass_percent), "passPercent", "Pass mark", 1, 100) || e.pass_percent,
      randomQuestions: Boolean(pick("randomQuestions", e.random_questions)), shuffleOptions: Boolean(pick("shuffleOptions", e.shuffle_options)),
    };
    await query("UPDATE uni_exams SET question_count = :n, duration_minutes = :d, pass_percent = :p, random_questions = :r, shuffle_options = :s, updated_by = :u WHERE id = :id", { n: next.questionCount, d: next.durationMinutes, p: next.passPercent, r: next.randomQuestions ? 1 : 0, s: next.shuffleOptions ? 1 : 0, u: ctx.user.id, id: e.id }, conn);
    await log(ctx, "exam.updated", "exam", lessonId, { before: { questionCount: e.question_count, durationMinutes: e.duration_minutes, passPercent: e.pass_percent, randomQuestions: Boolean(e.random_questions), shuffleOptions: Boolean(e.shuffle_options) }, after: next }, conn);
  });
}
async function saveQuestion(lessonId, questionId, body, ctx) {
  const q = cleanQuestion(body);
  return tx(async (conn) => {
    const e = await examOf(lessonId, conn, true);
    const p = { q: q.question, o: JSON.stringify(q.options), c: q.correct, x: q.explanation || null, u: ctx.user.id };
    if (questionId) {
      const r = await query("UPDATE uni_questions SET question = :q, options_json = :o, correct_index = :c, explanation = :x, updated_by = :u WHERE id = :id AND exam_id = :e AND removed_at IS NULL", { ...p, id: idOf(questionId), e: e.id }, conn);
      if (!r.affectedRows) throw notFound("Question not found.");
      await log(ctx, "question.updated", "exam", lessonId, { after: { questionId: String(questionId), question: q.question.slice(0, 200) } }, conn);
      return String(questionId);
    }
    const r = await query("INSERT INTO uni_questions (exam_id, question, options_json, correct_index, explanation, sort_order, created_by, updated_by) VALUES (:e, :q, :o, :c, :x, :n, :u, :u)", { ...p, e: e.id, n: await nextOrder("uni_questions", "exam_id = :e", { e: e.id }, conn) }, conn);
    await log(ctx, "question.created", "exam", lessonId, { after: { questionId: String(r.insertId), question: q.question.slice(0, 200) } }, conn);
    return String(r.insertId);
  });
}
async function removeQuestion(lessonId, questionId, ctx) {
  const e = await examOf(lessonId);
  const r = await query("UPDATE uni_questions SET removed_at = CURRENT_TIMESTAMP(3), updated_by = :u WHERE id = :id AND exam_id = :e AND removed_at IS NULL", { u: ctx.user.id, id: idOf(questionId), e: e.id });
  if (!r.affectedRows) throw notFound("Question not found.");
  await log(ctx, "question.deleted", "exam", lessonId, { before: { questionId: String(questionId) } });
}
async function reorderQuestions(lessonId, ids, ctx) {
  const want = (Array.isArray(ids) ? ids : []).map(idOf);
  return tx(async (conn) => {
    const e = await examOf(lessonId, conn, true);
    const have = (await query("SELECT id FROM uni_questions WHERE exam_id = :e AND removed_at IS NULL", { e: e.id }, conn)).map((r) => String(r.id));
    if (want.length !== have.length || want.some((x) => !have.includes(x))) throw conflict("The question list changed in the meantime. Reload the page and try again.");
    await applyOrder("uni_questions", want, conn);
    await log(ctx, "question.reordered", "exam", lessonId, { after: { order: want } }, conn);
  });
}
async function examJson(lessonId) {
  const l = await row("lesson", lessonId);
  const e = await examOf(lessonId);
  const qs = await query("SELECT * FROM uni_questions WHERE exam_id = :e AND removed_at IS NULL ORDER BY sort_order, id", { e: e.id });
  const pub = e.published_version_id ? await require("./versions.js").get(e.published_version_id) : null;
  const sat = await one("SELECT COUNT(DISTINCT enrollment_id) AS c FROM uni_exam_attempts WHERE lesson_id = :l", { l: l.id });
  return {
    id: s(e.id), lessonId: s(l.id), lessonTitle: l.title, lessonStatus: l.status, completionRule: l.completion_rule, questionCount: e.question_count, durationMinutes: e.duration_minutes, passPercent: e.pass_percent, randomQuestions: Boolean(e.random_questions), shuffleOptions: Boolean(e.shuffle_options),
    publishedVersion: pub ? pub.no : null, hasChanges: pub ? await publishing.hasChanges("exam", e) : false, learnersWithAttempts: Number(sat.c),
    questions: qs.map((q) => ({ id: s(q.id), question: q.question, options: json(q.options_json, []), correct: q.correct_index, explanation: q.explanation || "", updatedAt: iso(q.updated_at) })),
  };
}

// ── Duplicate ──
/** Full copy as a draft: modules, lessons, settings, downloads, exams and questions. Videos are shared, not copied. No learner data. */
async function duplicateCourse(id, body, ctx) {
  return tx(async (conn) => {
    const c = await row("course", id, conn);
    const u = ctx.user.id;
    const title = str(body.title, 200) || `Copy of ${c.title}`.slice(0, 200);
    const r = await query(
      `INSERT INTO uni_courses (slug, title, summary, description, objectives_json, category, difficulty, access_type, price_amount, price_currency, estimated_minutes, more_coming, certificates_json, thumb_file_id, banner_file_id, sort_order, created_by, updated_by)
       SELECT :slug, :t, summary, description, objectives_json, category, difficulty, access_type, price_amount, price_currency, estimated_minutes, more_coming, certificates_json, thumb_file_id, banner_file_id, :n, :u, :u FROM uni_courses WHERE id = :id`,
      { slug: await freeSlug(slugify(title), null, conn), t: title, n: await nextOrder("uni_courses", "", {}, conn), u, id: c.id }, conn
    );
    const nc = r.insertId;
    await query("INSERT INTO uni_course_prerequisites (course_id, requires_course_id) SELECT :n, requires_course_id FROM uni_course_prerequisites WHERE course_id = :id", { n: nc, id: c.id }, conn);
    let lessons = 0;
    let questions = 0;
    for (const m of await query("SELECT * FROM uni_modules WHERE course_id = :id AND status <> 'archived' ORDER BY sort_order, id", { id: c.id }, conn)) {
      const nm = (await query("INSERT INTO uni_modules (course_id, title, description, objectives_json, sort_order, created_by, updated_by) SELECT :c, title, description, objectives_json, sort_order, :u, :u FROM uni_modules WHERE id = :id", { c: nc, u, id: m.id }, conn)).insertId;
      for (const l of await query("SELECT id FROM uni_lessons WHERE module_id = :id AND status <> 'archived' ORDER BY sort_order, id", { id: m.id }, conn)) {
        const nl = (await query("INSERT INTO uni_lessons (module_id, title, description, video_id, completion_rule, watch_percent, tracks_json, sort_order, created_by, updated_by) SELECT :m, title, description, video_id, completion_rule, watch_percent, tracks_json, sort_order, :u, :u FROM uni_lessons WHERE id = :id", { m: nm, u, id: l.id }, conn)).insertId;
        lessons++;
        await query("INSERT INTO uni_lesson_resources (lesson_id, file_id, title, sort_order, created_by) SELECT :n, file_id, title, sort_order, :u FROM uni_lesson_resources WHERE lesson_id = :id AND removed_at IS NULL", { n: nl, u, id: l.id }, conn);
        const ne = (await query("INSERT INTO uni_exams (lesson_id, question_count, duration_minutes, pass_percent, random_questions, shuffle_options, updated_by) SELECT :n, question_count, duration_minutes, pass_percent, random_questions, shuffle_options, :u FROM uni_exams WHERE lesson_id = :id", { n: nl, u, id: l.id }, conn)).insertId;
        questions += (await query("INSERT INTO uni_questions (exam_id, question, options_json, correct_index, explanation, sort_order, created_by, updated_by) SELECT :n, q.question, q.options_json, q.correct_index, q.explanation, q.sort_order, :u, :u FROM uni_questions q JOIN uni_exams e ON e.id = q.exam_id WHERE e.lesson_id = :id AND q.removed_at IS NULL", { n: ne, u, id: l.id }, conn)).affectedRows;
      }
    }
    await log(ctx, "course.duplicated", "course", nc, { before: { fromCourseId: String(c.id) }, after: { title, lessons, questions } }, conn);
    return { id: String(nc), lessons, questions };
  });
}

// ── Course file (import / export) ──
const FORMAT = "ixitek-university-course/1";
async function exportCourse(id, ctx) {
  const c = await row("course", id);
  const mods = await query("SELECT * FROM uni_modules WHERE course_id = :id AND status <> 'archived' ORDER BY sort_order, id", { id: c.id });
  const out = {
    format: FORMAT, course: { title: c.title, summary: c.summary, description: c.description || "", objectives: json(c.objectives_json, []), category: c.category, difficulty: c.difficulty, accessType: c.access_type, priceAmount: s(c.price_amount), priceCurrency: c.price_currency, estimatedMinutes: c.estimated_minutes, moreComing: Boolean(c.more_coming), certificates: json(c.certificates_json, []) },
    modules: [],
  };
  for (const m of mods) {
    const lessons = [];
    for (const l of await query("SELECT * FROM uni_lessons WHERE module_id = :id AND status <> 'archived' ORDER BY sort_order, id", { id: m.id })) {
      const e = await examJson(l.id);
      lessons.push({
        title: l.title, description: l.description || "", completionRule: l.completion_rule, watchPercent: l.watch_percent, tracks: json(l.tracks_json, null) || undefined,
        exam: { questionCount: e.questionCount, durationMinutes: e.durationMinutes, passPercent: e.passPercent, randomQuestions: e.randomQuestions, shuffleOptions: e.shuffleOptions, questions: e.questions.map((q) => ({ question: q.question, options: q.options, correct: q.correct, explanation: q.explanation })) },
      });
    }
    out.modules.push({ title: m.title, description: m.description || "", objectives: json(m.objectives_json, []), lessons });
  }
  await log(ctx, "course.exported", "course", c.id, {});
  return out;
}
/** Create a draft course from a course file. All or nothing; every problem names its place in the file. */
async function importCourse(data, ctx) {
  if (!data || data.format !== FORMAT || !data.course || !Array.isArray(data.modules)) throw badRequest("This is not an Ixitek University course file.");
  if (data.modules.length > 100 || data.modules.reduce((n, m) => n + (m.lessons || []).length, 0) > 1000) throw badRequest("This course file is too large.");
  const at = async (where, fn) => {
    try {
      return await fn();
    } catch (err) {
      if (err.expose) throw badRequest(`${where}: ${err.message}`);
      throw err;
    }
  };
  // Check everything first, then write.
  const course = await at("Course", () => cleanCourse(data.course));
  const { pass_percent: defPass } = await options.load();
  const modules = [];
  for (const [mi, m] of data.modules.entries()) {
    const mod = await at(`Module ${mi + 1}`, () => cleanModule(m));
    mod.lessons = [];
    for (const [li, l] of (m.lessons || []).entries()) {
      const where = `Module ${mi + 1}, lesson ${li + 1}`;
      const les = await at(where, () => cleanLesson(l));
      const e = l.exam || {};
      les.exam = await at(`${where}, exam`, () => ({ questionCount: intOrNull(e.questionCount, "questionCount", "Number of questions", 1, 200), durationMinutes: intOrNull(e.durationMinutes, "durationMinutes", "Exam time", 1, 600), passPercent: intOrNull(e.passPercent, "passPercent", "Pass mark", 1, 100) || defPass, randomQuestions: e.randomQuestions !== false, shuffleOptions: e.shuffleOptions !== false }));
      les.questions = [];
      for (const [qi, q] of (e.questions || []).entries()) les.questions.push(await at(`${where}, question ${qi + 1}`, () => cleanQuestion(q)));
      mod.lessons.push(les);
    }
    modules.push(mod);
  }
  return tx(async (conn) => {
    const u = ctx.user.id;
    const cid = (await query(
      `INSERT INTO uni_courses (slug, title, summary, description, objectives_json, category, difficulty, access_type, price_amount, price_currency, estimated_minutes, more_coming, certificates_json, sort_order, created_by, updated_by)
       VALUES (:slug, :t, :s, :d, :o, :c, :df, :a, :pa, :pc, :m, :mc, :cj, :so, :u, :u)`,
      { mc: course.moreComing ? 1 : 0, cj: asJson(course.certificates), slug: await freeSlug(slugify(course.title), null, conn), t: course.title, s: course.summary, d: course.description || null, o: JSON.stringify(course.objectives), c: course.category, df: course.difficulty, a: course.accessType, pa: course.priceAmount, pc: course.priceCurrency, m: course.estimatedMinutes, so: await nextOrder("uni_courses", "", {}, conn), u }, conn
    )).insertId;
    let lessons = 0;
    let questions = 0;
    for (const [mi, m] of modules.entries()) {
      const mid = (await query("INSERT INTO uni_modules (course_id, title, description, objectives_json, sort_order, created_by, updated_by) VALUES (:c, :t, :d, :o, :n, :u, :u)", { c: cid, t: m.title, d: m.description || null, o: JSON.stringify(m.objectives), n: mi + 1, u }, conn)).insertId;
      for (const [li, l] of m.lessons.entries()) {
        const lid = (await query("INSERT INTO uni_lessons (module_id, title, description, completion_rule, watch_percent, tracks_json, sort_order, created_by, updated_by) VALUES (:m, :t, :d, :c, :w, :tr, :n, :u, :u)", { tr: asJson(l.tracks), m: mid, t: l.title, d: l.description || null, c: l.completionRule, w: l.watchPercent, n: li + 1, u }, conn)).insertId;
        const eid = (await query("INSERT INTO uni_exams (lesson_id, question_count, duration_minutes, pass_percent, random_questions, shuffle_options, updated_by) VALUES (:l, :q, :d, :p, :r, :s, :u)", { l: lid, q: l.exam.questionCount, d: l.exam.durationMinutes, p: l.exam.passPercent, r: l.exam.randomQuestions ? 1 : 0, s: l.exam.shuffleOptions ? 1 : 0, u }, conn)).insertId;
        lessons++;
        for (const [qi, q] of l.questions.entries()) (await query("INSERT INTO uni_questions (exam_id, question, options_json, correct_index, explanation, sort_order, created_by, updated_by) VALUES (:e, :q, :o, :c, :x, :n, :u, :u)", { e: eid, q: q.question, o: JSON.stringify(q.options), c: q.correct, x: q.explanation || null, n: qi + 1, u }, conn), questions++);
      }
    }
    await log(ctx, "course.imported", "course", cid, { after: { title: course.title, modules: modules.length, lessons, questions } }, conn);
    return { id: String(cid), modules: modules.length, lessons, questions };
  });
}

// ── Reading for the admin panel ──
async function versionNos(ids) {
  const m = await require("./versions.js").getMany(ids);
  return (id) => (id && m.get(String(id)) ? m.get(String(id)).no : null);
}

async function listCourses({ status, q } = {}) {
  const where = [];
  const p = {};
  if (["draft", "published", "archived"].includes(status)) (where.push("c.status = :s"), (p.s = status));
  else if (status !== "all") where.push("c.status <> 'archived'");
  if (str(q, 100)) (where.push("(c.title LIKE :q OR c.category LIKE :q)"), (p.q = `%${str(q, 100)}%`));
  const rows = await query(
    `SELECT c.*, (SELECT COUNT(*) FROM uni_modules m WHERE m.course_id = c.id AND m.status <> 'archived') AS modules,
            (SELECT COUNT(*) FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id WHERE m.course_id = c.id AND l.status <> 'archived' AND m.status <> 'archived') AS lessons,
            (SELECT COUNT(*) FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id WHERE m.course_id = c.id AND l.status = 'published' AND m.status = 'published') AS live_lessons,
            (SELECT COUNT(*) FROM uni_enrollments e WHERE e.course_id = c.id) AS enrollments
       FROM uni_courses c ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.sort_order, c.id`, p
  );
  const no = await versionNos(rows.map((r) => r.published_version_id));
  const out = [];
  for (const c of rows) out.push({ ...courseJson(c, no), modules: Number(c.modules), lessons: Number(c.lessons), liveLessons: Number(c.live_lessons), enrollments: Number(c.enrollments), hasChanges: c.status === "published" ? await publishing.hasChanges("course", c) : false });
  return out;
}
const courseJson = (c, no) => ({
  id: s(c.id), slug: c.slug, title: c.title, summary: c.summary, description: c.description || "", objectives: json(c.objectives_json, []), category: c.category, difficulty: c.difficulty, accessType: c.access_type, priceAmount: s(c.price_amount), priceCurrency: c.price_currency,
  estimatedMinutes: c.estimated_minutes, moreComing: Boolean(c.more_coming), certificates: json(c.certificates_json, []), thumb: s(c.thumb_file_id), banner: s(c.banner_file_id), status: c.status, publishAt: iso(c.publish_at), publishError: c.publish_error, publishedAt: iso(c.published_at), version: no(c.published_version_id), createdAt: iso(c.created_at), updatedAt: iso(c.updated_at),
});

/** The whole course as the admin edits it: modules, lessons, video and exam state, and what is missing. */
async function courseDetail(id) {
  const c = await row("course", id);
  const mods = await query("SELECT * FROM uni_modules WHERE course_id = :id ORDER BY sort_order, id", { id: c.id });
  const lessons = await lessonRows("m.course_id = :id", { id: c.id });
  const no = await versionNos([c.published_version_id, ...mods.map((m) => m.published_version_id)]);
  const pre = await query("SELECT p.requires_course_id AS id, c.title, c.status FROM uni_course_prerequisites p JOIN uni_courses c ON c.id = p.requires_course_id WHERE p.course_id = :id ORDER BY c.title", { id: c.id });
  const learners = await one("SELECT COUNT(*) AS total, COALESCE(SUM(status = 'completed'), 0) AS done FROM uni_enrollments WHERE course_id = :id", { id: c.id });
  const modules = [];
  for (const m of mods) modules.push({ ...moduleJson(m, no), hasChanges: m.status === "published" ? await publishing.hasChanges("module", m) : false, lessons: lessons.filter((l) => l.moduleId === String(m.id)) });
  return { ...courseJson(c, no), hasChanges: c.status === "published" ? await publishing.hasChanges("course", c) : false, prerequisites: pre.map((x) => ({ id: s(x.id), title: x.title, status: x.status })), learners: Number(learners.total), completed: Number(learners.done), modules };
}
const moduleJson = (m, no) => ({ id: s(m.id), courseId: s(m.course_id), title: m.title, description: m.description || "", objectives: json(m.objectives_json, []), status: m.status, version: no(m.published_version_id), publishedAt: iso(m.published_at), updatedAt: iso(m.updated_at) });

async function lessonRows(where, params) {
  const rows = await query(
    `SELECT l.*, m.course_id, m.title AS module_title, m.status AS module_status, c.title AS course_title, c.status AS course_status, c.slug AS course_slug, c.certificates_json, v.title AS video_title, v.status AS v_status, v.current_version_id, v.published_version_id AS v_pub,
            cv.upload_status, cv.processing_status, cv.progress_percent AS v_progress, COALESCE(pv.duration_ms, cv.duration_ms) AS duration_ms, e.question_count, e.pass_percent, e.duration_minutes,
            (SELECT COUNT(*) FROM uni_questions q WHERE q.exam_id = e.id AND q.removed_at IS NULL) AS questions,
            (SELECT COUNT(*) FROM uni_lesson_resources r WHERE r.lesson_id = l.id AND r.removed_at IS NULL) AS resources
       FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id JOIN uni_courses c ON c.id = m.course_id
       LEFT JOIN uni_videos v ON v.id = l.video_id LEFT JOIN uni_video_versions cv ON cv.id = v.current_version_id LEFT JOIN uni_video_versions pv ON pv.id = v.published_version_id
       LEFT JOIN uni_exams e ON e.lesson_id = l.id
      WHERE ${where} ORDER BY c.sort_order, c.id, m.sort_order, m.id, l.sort_order, l.id`, params
  );
  const no = await versionNos(rows.map((r) => r.published_version_id));
  const { states } = require("../media/videos.js");
  const out = [];
  for (const l of rows) {
    out.push({
      id: s(l.id), moduleId: s(l.module_id), module: l.module_title, moduleStatus: l.module_status, courseId: s(l.course_id), course: l.course_title, courseStatus: l.course_status, courseSlug: l.course_slug, title: l.title, completionRule: l.completion_rule, watchPercent: l.watch_percent, tracks: json(l.tracks_json, null) || [], certificates: json(l.certificates_json, []), status: l.status, version: no(l.published_version_id),
      publishAt: iso(l.publish_at), publishError: l.publish_error, publishedAt: iso(l.published_at), updatedAt: iso(l.updated_at),
      video: l.video_id ? { id: s(l.video_id), title: l.video_title, durationMs: l.duration_ms === null ? null : Number(l.duration_ms), progress: l.v_progress, ...states({ status: l.v_status, current_version_id: l.current_version_id, published_version_id: l.v_pub }, l) } : null,
      exam: { questions: Number(l.questions), questionCount: l.question_count, passPercent: l.pass_percent, durationMinutes: l.duration_minutes }, resources: Number(l.resources),
      problems: await publishing.lessonProblems(l), hasChanges: l.status === "published" ? await publishing.hasChanges("lesson", l) : false,
    });
  }
  return out;
}
async function lessonDetail(id) {
  const l = await row("lesson", id);
  const [base] = await lessonRows("l.id = :id", { id: l.id });
  const res = await query("SELECT r.id, r.title, f.original_name, f.mime, f.bytes FROM uni_lesson_resources r JOIN files f ON f.id = r.file_id WHERE r.lesson_id = :id AND r.removed_at IS NULL ORDER BY r.sort_order, r.id", { id: l.id });
  const p = await one("SELECT COUNT(*) AS opened, COALESCE(SUM(completed_at IS NOT NULL), 0) AS done FROM uni_lesson_progress WHERE lesson_id = :id", { id: l.id });
  return { ...base, description: l.description || "", resourceList: res.map((r) => ({ id: s(r.id), title: r.title, name: r.original_name, mime: r.mime, bytes: Number(r.bytes) })), learnersOpened: Number(p.opened), learnersCompleted: Number(p.done) };
}
/** Course → module → lesson names for the selectors. */
async function tree() {
  const rows = await queryText(
    `SELECT c.id AS cid, c.title AS ct, c.status AS cs, m.id AS mid, m.title AS mt, m.status AS ms, l.id AS lid, l.title AS lt, l.status AS ls, l.video_id AS lv
       FROM uni_courses c LEFT JOIN uni_modules m ON m.course_id = c.id AND m.status <> 'archived' LEFT JOIN uni_lessons l ON l.module_id = m.id AND l.status <> 'archived'
      WHERE c.status <> 'archived' ORDER BY c.sort_order, c.id, m.sort_order, m.id, l.sort_order, l.id`, []
  );
  const out = [];
  for (const r of rows) {
    let c = out.find((x) => x.id === s(r.cid));
    if (!c) out.push((c = { id: s(r.cid), title: r.ct, status: r.cs, modules: [] }));
    if (!r.mid) continue;
    let m = c.modules.find((x) => x.id === s(r.mid));
    if (!m) c.modules.push((m = { id: s(r.mid), title: r.mt, status: r.ms, lessons: [] }));
    if (r.lid) m.lessons.push({ id: s(r.lid), title: r.lt, status: r.ls, hasVideo: Boolean(r.lv) });
  }
  return out;
}

module.exports = {
  createCourse, updateCourse, setCourseImage, reorder, createModule, updateModule, createLesson, updateLesson, moveLesson, addResource, updateResource, removeResource,
  updateExam, saveQuestion, removeQuestion, reorderQuestions, examJson, duplicateCourse, exportCourse, importCourse, listCourses, courseDetail, lessonRows, lessonDetail, tree, FORMAT,
};
