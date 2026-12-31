-- Certificates by role, and courses that are published module by module.
-- Only adds columns; existing courses, learners and certificates keep working as before.

-- more_coming: lessons are still being added, so nobody can finish the course yet.
-- certificates_json: [{ key, title }]. Empty = one certificate with the course name.
ALTER TABLE uni_courses
  ADD COLUMN more_coming TINYINT(1) NOT NULL DEFAULT 0 AFTER estimated_minutes,
  ADD COLUMN certificates_json JSON NULL AFTER more_coming;

-- Certificate keys this lesson counts for. NULL = every learner takes it.
ALTER TABLE uni_lessons ADD COLUMN tracks_json JSON NULL AFTER watch_percent;

-- The certificate this learner is working towards.
ALTER TABLE uni_enrollments ADD COLUMN track VARCHAR(40) NULL;

-- Name of the certificate as printed, for example "Ixitek Sales Engineer".
ALTER TABLE uni_certificates ADD COLUMN award_title VARCHAR(200) NULL AFTER course_title;
