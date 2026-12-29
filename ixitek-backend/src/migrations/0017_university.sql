-- Ixitek University: courses, modules, lessons, private videos, exams,
-- students, enrolments, server-recorded progress, retakes, certificates and
-- immutable published versions. Additive only: no existing table is changed.
--
-- Editable working copies live in uni_courses / uni_modules / uni_lessons /
-- uni_exams / uni_questions / uni_videos. Learners never read those directly:
-- they read the snapshots in uni_versions, pinned per enrolment through the
-- course version (a full manifest of modules, lessons, exams and videos).

CREATE TABLE uni_videos (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title              VARCHAR(200) NOT NULL,
  description        TEXT NULL,
  language           VARCHAR(20) NOT NULL DEFAULT 'en',
  status             ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  -- Newest uploaded file (may still be processing) and the one learners get.
  current_version_id   BIGINT UNSIGNED NULL,
  published_version_id BIGINT UNSIGNED NULL,
  sort_order         INT NOT NULL DEFAULT 0,
  created_by         BIGINT UNSIGNED NULL,
  updated_by         BIGINT UNSIGNED NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  published_at       DATETIME(3) NULL,
  deleted_at         DATETIME(3) NULL,
  KEY idx_uni_videos_status (status),
  KEY idx_uni_videos_created (created_at),
  CONSTRAINT fk_uni_videos_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per uploaded file. Files are in private storage; only keys are here.
CREATE TABLE uni_video_versions (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  video_id           BIGINT UNSIGNED NOT NULL,
  version_no         INT NOT NULL,
  original_name      VARCHAR(255) NOT NULL DEFAULT '',
  mime               VARCHAR(100) NOT NULL DEFAULT '',
  bytes              BIGINT NOT NULL DEFAULT 0,
  sha256             CHAR(64) NULL,
  source_key         VARCHAR(500) NULL,
  upload_status      ENUM('uploading','uploaded','failed') NOT NULL DEFAULT 'uploading',
  processing_status  ENUM('waiting','queued','processing','ready','failed') NOT NULL DEFAULT 'waiting',
  progress_percent   TINYINT UNSIGNED NOT NULL DEFAULT 0,
  attempts           INT NOT NULL DEFAULT 0,
  error_message      VARCHAR(1000) NULL,
  locked_by          VARCHAR(80) NULL,
  heartbeat_at       DATETIME(3) NULL,
  duration_ms        BIGINT NULL,
  width              INT NULL,
  height             INT NULL,
  hls_prefix         VARCHAR(500) NULL,
  segment_ms         INT NOT NULL DEFAULT 6000,
  renditions_json    JSON NULL,
  keys_json          JSON NULL,
  auto_thumb_key     VARCHAR(500) NULL,
  custom_thumb_key   VARCHAR(500) NULL,
  hls_bytes          BIGINT NOT NULL DEFAULT 0,
  uploaded_by        BIGINT UNSIGNED NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  uploaded_at        DATETIME(3) NULL,
  processed_at       DATETIME(3) NULL,
  files_removed_at   DATETIME(3) NULL,
  UNIQUE KEY uq_uni_video_version (video_id, version_no),
  KEY idx_uni_vv_processing (processing_status, heartbeat_at),
  CONSTRAINT fk_uni_vv_video FOREIGN KEY (video_id) REFERENCES uni_videos(id),
  CONSTRAINT fk_uni_vv_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Resumable uploads: which 1..n chunks have arrived (one row per chunk).
CREATE TABLE uni_uploads (
  id               CHAR(36) NOT NULL PRIMARY KEY,
  video_id         BIGINT UNSIGNED NOT NULL,
  video_version_id BIGINT UNSIGNED NOT NULL,
  part_key         VARCHAR(500) NOT NULL,
  file_name        VARCHAR(255) NOT NULL,
  fingerprint      VARCHAR(190) NOT NULL DEFAULT '',
  bytes            BIGINT NOT NULL,
  chunk_bytes      INT NOT NULL,
  total_chunks     INT NOT NULL,
  status           ENUM('uploading','completed','cancelled','expired') NOT NULL DEFAULT 'uploading',
  publish_when_ready TINYINT(1) NOT NULL DEFAULT 0,
  created_by       BIGINT UNSIGNED NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_chunk_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at      DATETIME(3) NULL,
  KEY idx_uni_uploads_status (status, last_chunk_at),
  KEY idx_uni_uploads_version (video_version_id),
  CONSTRAINT fk_uni_uploads_video FOREIGN KEY (video_id) REFERENCES uni_videos(id),
  CONSTRAINT fk_uni_uploads_version FOREIGN KEY (video_version_id) REFERENCES uni_video_versions(id),
  CONSTRAINT fk_uni_uploads_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_upload_chunks (
  upload_id  CHAR(36) NOT NULL,
  chunk_no   INT NOT NULL,
  bytes      INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (upload_id, chunk_no),
  CONSTRAINT fk_uni_chunks_upload FOREIGN KEY (upload_id) REFERENCES uni_uploads(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Captions are WebVTT text (editable in the admin panel), not binaries.
CREATE TABLE uni_video_captions (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  video_id   BIGINT UNSIGNED NOT NULL,
  language   VARCHAR(20) NOT NULL,
  label      VARCHAR(80) NOT NULL,
  vtt        MEDIUMTEXT NOT NULL,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_caption_lang (video_id, language),
  CONSTRAINT fk_uni_captions_video FOREIGN KEY (video_id) REFERENCES uni_videos(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Immutable published snapshots (course, module, lesson, exam, video).
-- Rows are only ever inserted.
CREATE TABLE uni_versions (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity_type      ENUM('course','module','lesson','exam','video') NOT NULL,
  entity_id        BIGINT UNSIGNED NOT NULL,
  version_no       INT NOT NULL,
  snapshot_json    JSON NOT NULL,
  checksum         CHAR(64) NOT NULL,
  change_note      VARCHAR(500) NULL,
  restored_from_id BIGINT UNSIGNED NULL,
  created_by       BIGINT UNSIGNED NULL,
  created_by_email VARCHAR(254) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_version (entity_type, entity_id, version_no),
  CONSTRAINT fk_uni_versions_from FOREIGN KEY (restored_from_id) REFERENCES uni_versions(id),
  CONSTRAINT fk_uni_versions_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE uni_videos
  ADD CONSTRAINT fk_uni_videos_current FOREIGN KEY (current_version_id) REFERENCES uni_video_versions(id),
  ADD CONSTRAINT fk_uni_videos_published FOREIGN KEY (published_version_id) REFERENCES uni_video_versions(id);

CREATE TABLE uni_courses (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  slug                 VARCHAR(160) NOT NULL,
  title                VARCHAR(200) NOT NULL,
  summary              VARCHAR(500) NOT NULL DEFAULT '',
  description          TEXT NULL,
  objectives_json      JSON NULL,
  category             VARCHAR(100) NOT NULL DEFAULT '',
  difficulty           ENUM('beginner','intermediate','advanced') NOT NULL DEFAULT 'beginner',
  access_type          ENUM('free','paid') NOT NULL DEFAULT 'free',
  price_amount         DECIMAL(12,2) NULL,
  price_currency       CHAR(3) NULL,
  estimated_minutes    INT NULL,
  thumb_file_id        BIGINT UNSIGNED NULL,
  banner_file_id       BIGINT UNSIGNED NULL,
  sort_order           INT NOT NULL DEFAULT 0,
  status               ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  publish_at           DATETIME(3) NULL,
  publish_error        VARCHAR(1000) NULL,
  published_version_id BIGINT UNSIGNED NULL,
  published_at         DATETIME(3) NULL,
  archived_at          DATETIME(3) NULL,
  created_by           BIGINT UNSIGNED NULL,
  updated_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_courses_slug (slug),
  KEY idx_uni_courses_status (status, sort_order),
  KEY idx_uni_courses_publish_at (publish_at),
  CONSTRAINT fk_uni_courses_thumb FOREIGN KEY (thumb_file_id) REFERENCES files(id),
  CONSTRAINT fk_uni_courses_banner FOREIGN KEY (banner_file_id) REFERENCES files(id),
  CONSTRAINT fk_uni_courses_version FOREIGN KEY (published_version_id) REFERENCES uni_versions(id),
  CONSTRAINT fk_uni_courses_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_course_prerequisites (
  course_id          BIGINT UNSIGNED NOT NULL,
  requires_course_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (course_id, requires_course_id),
  CONSTRAINT fk_uni_prereq_course FOREIGN KEY (course_id) REFERENCES uni_courses(id),
  CONSTRAINT fk_uni_prereq_requires FOREIGN KEY (requires_course_id) REFERENCES uni_courses(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_modules (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  course_id            BIGINT UNSIGNED NOT NULL,
  title                VARCHAR(200) NOT NULL,
  description          TEXT NULL,
  objectives_json      JSON NULL,
  sort_order           INT NOT NULL DEFAULT 0,
  status               ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  published_version_id BIGINT UNSIGNED NULL,
  published_at         DATETIME(3) NULL,
  created_by           BIGINT UNSIGNED NULL,
  updated_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_uni_modules_course (course_id, sort_order),
  CONSTRAINT fk_uni_modules_course FOREIGN KEY (course_id) REFERENCES uni_courses(id),
  CONSTRAINT fk_uni_modules_version FOREIGN KEY (published_version_id) REFERENCES uni_versions(id),
  CONSTRAINT fk_uni_modules_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_lessons (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  module_id            BIGINT UNSIGNED NOT NULL,
  title                VARCHAR(200) NOT NULL,
  description          MEDIUMTEXT NULL,
  video_id             BIGINT UNSIGNED NULL,
  completion_rule      ENUM('video_and_exam','video_only') NOT NULL DEFAULT 'video_and_exam',
  watch_percent        TINYINT UNSIGNED NOT NULL DEFAULT 90,
  sort_order           INT NOT NULL DEFAULT 0,
  status               ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  publish_at           DATETIME(3) NULL,
  publish_error        VARCHAR(1000) NULL,
  published_version_id BIGINT UNSIGNED NULL,
  published_at         DATETIME(3) NULL,
  created_by           BIGINT UNSIGNED NULL,
  updated_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_uni_lessons_module (module_id, sort_order),
  KEY idx_uni_lessons_video (video_id),
  KEY idx_uni_lessons_publish_at (publish_at),
  CONSTRAINT fk_uni_lessons_module FOREIGN KEY (module_id) REFERENCES uni_modules(id),
  CONSTRAINT fk_uni_lessons_video FOREIGN KEY (video_id) REFERENCES uni_videos(id),
  CONSTRAINT fk_uni_lessons_version FOREIGN KEY (published_version_id) REFERENCES uni_versions(id),
  CONSTRAINT fk_uni_lessons_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_lesson_resources (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lesson_id  BIGINT UNSIGNED NOT NULL,
  file_id    BIGINT UNSIGNED NOT NULL,
  title      VARCHAR(200) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  removed_at DATETIME(3) NULL,
  KEY idx_uni_resources_lesson (lesson_id, sort_order),
  CONSTRAINT fk_uni_resources_lesson FOREIGN KEY (lesson_id) REFERENCES uni_lessons(id),
  CONSTRAINT fk_uni_resources_file FOREIGN KEY (file_id) REFERENCES files(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One exam per lesson. duration_minutes NULL = no time limit;
-- question_count NULL = every question.
CREATE TABLE uni_exams (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lesson_id            BIGINT UNSIGNED NOT NULL,
  question_count       INT NULL,
  duration_minutes     INT NULL,
  pass_percent         TINYINT UNSIGNED NOT NULL DEFAULT 80,
  random_questions     TINYINT(1) NOT NULL DEFAULT 1,
  shuffle_options      TINYINT(1) NOT NULL DEFAULT 1,
  published_version_id BIGINT UNSIGNED NULL,
  updated_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_exams_lesson (lesson_id),
  CONSTRAINT fk_uni_exams_lesson FOREIGN KEY (lesson_id) REFERENCES uni_lessons(id),
  CONSTRAINT fk_uni_exams_version FOREIGN KEY (published_version_id) REFERENCES uni_versions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_questions (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  exam_id       BIGINT UNSIGNED NOT NULL,
  question      TEXT NOT NULL,
  options_json  JSON NOT NULL,
  correct_index TINYINT UNSIGNED NOT NULL,
  explanation   TEXT NULL,
  sort_order    INT NOT NULL DEFAULT 0,
  created_by    BIGINT UNSIGNED NULL,
  updated_by    BIGINT UNSIGNED NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  removed_at    DATETIME(3) NULL,
  KEY idx_uni_questions_exam (exam_id, sort_order),
  CONSTRAINT fk_uni_questions_exam FOREIGN KEY (exam_id) REFERENCES uni_exams(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A learner. The login is the existing Ixitek account (users).
CREATE TABLE uni_students (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id          BIGINT UNSIGNED NOT NULL,
  name             VARCHAR(150) NOT NULL,
  mobile           VARCHAR(20) NOT NULL,
  email            VARCHAR(254) NOT NULL,
  -- Normalised email used only to stop duplicate registrations.
  email_key        VARCHAR(254) NOT NULL,
  status           ENUM('active','suspended') NOT NULL DEFAULT 'active',
  suspended_reason VARCHAR(500) NULL,
  suspended_at     DATETIME(3) NULL,
  registered_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_active_at   DATETIME(3) NULL,
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_students_user (user_id),
  UNIQUE KEY uq_uni_students_mobile (mobile),
  UNIQUE KEY uq_uni_students_email (email_key),
  KEY idx_uni_students_name (name),
  CONSTRAINT fk_uni_students_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_enrollments (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  student_id        BIGINT UNSIGNED NOT NULL,
  course_id         BIGINT UNSIGNED NOT NULL,
  -- The published course version this learner follows.
  course_version_id BIGINT UNSIGNED NOT NULL,
  status            ENUM('pending','active','suspended','completed') NOT NULL DEFAULT 'active',
  source            ENUM('self','admin') NOT NULL DEFAULT 'self',
  progress_percent  TINYINT UNSIGNED NOT NULL DEFAULT 0,
  last_lesson_id    BIGINT UNSIGNED NULL,
  last_accessed_at  DATETIME(3) NULL,
  enrolled_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  activated_at      DATETIME(3) NULL,
  completed_at      DATETIME(3) NULL,
  suspended_reason  VARCHAR(500) NULL,
  created_by        BIGINT UNSIGNED NULL,
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_enrollment (student_id, course_id),
  KEY idx_uni_enroll_course (course_id, status),
  KEY idx_uni_enroll_date (enrolled_at),
  KEY idx_uni_enroll_access (last_accessed_at),
  CONSTRAINT fk_uni_enroll_student FOREIGN KEY (student_id) REFERENCES uni_students(id),
  CONSTRAINT fk_uni_enroll_course FOREIGN KEY (course_id) REFERENCES uni_courses(id),
  CONSTRAINT fk_uni_enroll_version FOREIGN KEY (course_version_id) REFERENCES uni_versions(id),
  CONSTRAINT fk_uni_enroll_lesson FOREIGN KEY (last_lesson_id) REFERENCES uni_lessons(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_lesson_progress (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  enrollment_id      BIGINT UNSIGNED NOT NULL,
  lesson_id          BIGINT UNSIGNED NOT NULL,
  video_version_id   BIGINT UNSIGNED NULL,
  -- Merged [startMs, endMs] ranges the server accepted as really played.
  watched_json       JSON NULL,
  watched_percent    DECIMAL(5,2) NOT NULL DEFAULT 0,
  position_ms        BIGINT NOT NULL DEFAULT 0,
  learning_ms        BIGINT NOT NULL DEFAULT 0,
  first_opened_at    DATETIME(3) NULL,
  last_opened_at     DATETIME(3) NULL,
  video_completed_at DATETIME(3) NULL,
  -- Exam version this learner is sitting; stays put when the exam is edited.
  exam_version_id    BIGINT UNSIGNED NULL,
  best_score         DECIMAL(5,2) NULL,
  exam_passed_at     DATETIME(3) NULL,
  completed_at       DATETIME(3) NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_uni_progress (enrollment_id, lesson_id),
  KEY idx_uni_progress_lesson (lesson_id),
  CONSTRAINT fk_uni_progress_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id),
  CONSTRAINT fk_uni_progress_lesson FOREIGN KEY (lesson_id) REFERENCES uni_lessons(id),
  CONSTRAINT fk_uni_progress_video FOREIGN KEY (video_version_id) REFERENCES uni_video_versions(id),
  CONSTRAINT fk_uni_progress_exam FOREIGN KEY (exam_version_id) REFERENCES uni_versions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_playback_sessions (
  id                CHAR(36) NOT NULL PRIMARY KEY,
  user_id           BIGINT UNSIGNED NOT NULL,
  -- NULL for an admin preview (never recorded as learner progress).
  enrollment_id     BIGINT UNSIGNED NULL,
  lesson_id         BIGINT UNSIGNED NULL,
  video_version_id  BIGINT UNSIGNED NOT NULL,
  started_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_heartbeat_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ended_at          DATETIME(3) NULL,
  end_reason        VARCHAR(40) NULL,
  accepted_ms       BIGINT NOT NULL DEFAULT 0,
  rejected_ms       BIGINT NOT NULL DEFAULT 0,
  ip                VARCHAR(64) NULL,
  user_agent        VARCHAR(300) NULL,
  KEY idx_uni_play_user (user_id, ended_at, last_heartbeat_at),
  KEY idx_uni_play_enroll (enrollment_id, lesson_id),
  CONSTRAINT fk_uni_play_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_uni_play_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id),
  CONSTRAINT fk_uni_play_version FOREIGN KEY (video_version_id) REFERENCES uni_video_versions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Segments actually delivered in a session; watched time must match them.
CREATE TABLE uni_playback_segments (
  session_id CHAR(36) NOT NULL,
  seq        INT NOT NULL,
  PRIMARY KEY (session_id, seq),
  CONSTRAINT fk_uni_segments_session FOREIGN KEY (session_id) REFERENCES uni_playback_sessions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_playback_flags (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id      BIGINT UNSIGNED NOT NULL,
  session_id   CHAR(36) NULL,
  lesson_id    BIGINT UNSIGNED NULL,
  kind         VARCHAR(40) NOT NULL,
  details_json JSON NULL,
  ip           VARCHAR(64) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_uni_flags_user (user_id, created_at),
  KEY idx_uni_flags_created (created_at),
  CONSTRAINT fk_uni_flags_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_exam_attempts (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  enrollment_id   BIGINT UNSIGNED NOT NULL,
  lesson_id       BIGINT UNSIGNED NOT NULL,
  exam_version_id BIGINT UNSIGNED NOT NULL,
  attempt_no      INT NOT NULL,
  status          ENUM('in_progress','submitted','expired') NOT NULL DEFAULT 'in_progress',
  -- Question ids with the option order this learner saw. No answers here.
  paper_json      JSON NOT NULL,
  answers_json    JSON NULL,
  correct_count   INT NULL,
  question_total  INT NOT NULL,
  score_percent   DECIMAL(5,2) NULL,
  pass_percent    TINYINT UNSIGNED NOT NULL,
  passed          TINYINT(1) NULL,
  started_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at      DATETIME(3) NULL,
  submitted_at    DATETIME(3) NULL,
  ip              VARCHAR(64) NULL,
  UNIQUE KEY uq_uni_attempt_no (enrollment_id, lesson_id, attempt_no),
  KEY idx_uni_attempts_lesson (lesson_id, submitted_at),
  KEY idx_uni_attempts_open (status, expires_at),
  CONSTRAINT fk_uni_attempts_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id),
  CONSTRAINT fk_uni_attempts_lesson FOREIGN KEY (lesson_id) REFERENCES uni_lessons(id),
  CONSTRAINT fk_uni_attempts_version FOREIGN KEY (exam_version_id) REFERENCES uni_versions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_retake_requests (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  attempt_id      BIGINT UNSIGNED NOT NULL,
  enrollment_id   BIGINT UNSIGNED NOT NULL,
  lesson_id       BIGINT UNSIGNED NOT NULL,
  student_note    VARCHAR(1000) NULL,
  status          ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  remarks         VARCHAR(1000) NULL,
  decided_by      BIGINT UNSIGNED NULL,
  decided_at      DATETIME(3) NULL,
  -- The attempt taken with this approval (one approval = one attempt).
  used_attempt_id BIGINT UNSIGNED NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_uni_retakes_status (status, created_at),
  KEY idx_uni_retakes_enroll (enrollment_id, lesson_id),
  CONSTRAINT fk_uni_retakes_attempt FOREIGN KEY (attempt_id) REFERENCES uni_exam_attempts(id),
  CONSTRAINT fk_uni_retakes_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id),
  CONSTRAINT fk_uni_retakes_lesson FOREIGN KEY (lesson_id) REFERENCES uni_lessons(id),
  CONSTRAINT fk_uni_retakes_used FOREIGN KEY (used_attempt_id) REFERENCES uni_exam_attempts(id),
  CONSTRAINT fk_uni_retakes_decided_by FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE uni_certificates (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  certificate_no    VARCHAR(40) NOT NULL,
  enrollment_id     BIGINT UNSIGNED NOT NULL,
  student_id        BIGINT UNSIGNED NOT NULL,
  course_id         BIGINT UNSIGNED NOT NULL,
  course_version_id BIGINT UNSIGNED NOT NULL,
  holder_name       VARCHAR(150) NOT NULL,
  course_title      VARCHAR(200) NOT NULL,
  status            ENUM('valid','revoked','replaced') NOT NULL DEFAULT 'valid',
  issued_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at      DATETIME(3) NOT NULL,
  issued_by         BIGINT UNSIGNED NULL,
  status_reason     VARCHAR(500) NULL,
  status_changed_at DATETIME(3) NULL,
  status_changed_by BIGINT UNSIGNED NULL,
  replaces_id       BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_uni_certificate_no (certificate_no),
  KEY idx_uni_cert_enroll (enrollment_id, status),
  KEY idx_uni_cert_student (student_id),
  KEY idx_uni_cert_issued (issued_at),
  CONSTRAINT fk_uni_cert_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id),
  CONSTRAINT fk_uni_cert_student FOREIGN KEY (student_id) REFERENCES uni_students(id),
  CONSTRAINT fk_uni_cert_course FOREIGN KEY (course_id) REFERENCES uni_courses(id),
  CONSTRAINT fk_uni_cert_version FOREIGN KEY (course_version_id) REFERENCES uni_versions(id),
  CONSTRAINT fk_uni_cert_replaces FOREIGN KEY (replaces_id) REFERENCES uni_certificates(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Learner timeline (registration, access, playback, exams, decisions). Append-only.
CREATE TABLE uni_learning_events (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  student_id    BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NULL,
  course_id     BIGINT UNSIGNED NULL,
  lesson_id     BIGINT UNSIGNED NULL,
  event_type    VARCHAR(40) NOT NULL,
  data_json     JSON NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_uni_events_student (student_id, id),
  KEY idx_uni_events_course (course_id, event_type, created_at),
  KEY idx_uni_events_created (created_at),
  CONSTRAINT fk_uni_events_student FOREIGN KEY (student_id) REFERENCES uni_students(id),
  CONSTRAINT fk_uni_events_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Validated learning time per day (active learners, time reports).
CREATE TABLE uni_learning_days (
  enrollment_id BIGINT UNSIGNED NOT NULL,
  lesson_id     BIGINT UNSIGNED NOT NULL,
  day           DATE NOT NULL,
  learning_ms   BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (enrollment_id, lesson_id, day),
  KEY idx_uni_days_day (day),
  CONSTRAINT fk_uni_days_enroll FOREIGN KEY (enrollment_id) REFERENCES uni_enrollments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO permissions (code, module, description, is_sensitive) VALUES
  ('university.read',         'university', 'Open Ixitek University in the admin panel and see courses, videos and reports', 0),
  ('university.content',      'university', 'Create and edit courses, modules, lessons, exams and videos (drafts)', 0),
  ('university.publish',      'university', 'Publish, schedule, unpublish, archive and restore University content', 1),
  ('university.students',     'university', 'Manage students, enrolments and retake requests', 1),
  ('university.certificates', 'university', 'Revoke and reissue certificates', 1),
  ('university.reports',      'university', 'Export student and progress reports', 1),
  ('university.settings',     'university', 'Change University settings and reset learner progress', 1);

INSERT INTO role_permissions (role_code, permission_code)
  SELECT r.code, p.code FROM roles r JOIN permissions p ON p.module = 'university'
   WHERE r.code IN ('owner', 'super_admin');

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('content_manager', 'university.read'),
  ('content_manager', 'university.content'),
  ('content_manager', 'university.publish'),
  ('content_manager', 'university.reports'),
  ('support_manager', 'university.read'),
  ('support_manager', 'university.students'),
  ('support_manager', 'university.reports'),
  ('staff',           'university.read');

INSERT INTO settings (setting_key, value_json) VALUES
  ('university.enrollment_open', 'true'),
  ('university.pass_percent', '80'),
  ('university.watch_percent', '90'),
  ('university.max_upload_mb', '2048'),
  ('university.max_sessions', '1'),
  ('university.max_playback_rate', '2'),
  ('university.max_video_height', '1080'),
  ('university.transition', '"move"'),
  ('university.certificate_signatory', '""'),
  ('university.certificate_signatory_title', '""');
