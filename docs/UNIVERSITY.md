# Ixitek University

Video courses with exams and certificates, built into the Ixitek site. It uses the same accounts, admin panel, MySQL database, email outbox and audit log as the rest of the platform.

- Learners: `/university`
- Staff: **Admin → Ixitek University** (13 pages)
- API: `/api/university` (learners), `/api/admin/university` (staff)

## First start

1. Decide where videos are stored. Set `STORAGE_DIR` to a folder outside the app, or set only `BACKUP_DIR` outside the app: files then go to `ixitek-storage` next to the backup folder. With neither, a redeploy can delete them.
2. Deploy. Migration `0017_university.sql` runs on start. It only adds tables, permissions and settings, and a verified backup is taken first.
3. Open **University settings**. The page shows whether video processing, private storage, disk space and email are ready.
4. Create a course, or import a course file in **Course management → Import course file**.
5. Upload a video for each lesson, check the course with **Preview**, then publish.

## Environment variables

| Variable | Needed | Purpose |
|---|---|---|
| `STORAGE_DIR` | yes, in production, unless `BACKUP_DIR` is outside the app | Private folder for original and processed videos, images and downloads. Must be outside the app and outside any public web folder. Default: `ixitek-storage` next to `BACKUP_DIR`. |
| `MEDIA_KEY_SECRET` | recommended | Seals the video keys in the database and signs playback links. `JWT_SECRET` is used when it is empty. At least 32 random characters. |
| `EMAIL_PROVIDER` and its settings | no | Sends enrolment, retake and certificate emails. A mailbox saved in **Finance → Emails** does the same without variables. The University works without email. |
| `PUBLIC_SITE_URL` | yes | Address in certificate links and QR codes. |
| `FFMPEG_PATH` | no | Uses another ffmpeg. One is installed with the app (`ffmpeg-static`), and a system ffmpeg is used if that is missing. |
| `FFMPEG_THREADS` | no | CPU threads for one video, 1 to 4. The default is half of the CPU cores. |
| `JOBS_ENABLED` | no | Must stay `true` on at least one instance. Otherwise nothing is processed or published on schedule. |

Keep a copy of `MEDIA_KEY_SECRET`. If the value is lost or changed, processed videos stop playing until they are processed again from the original file (**Video library → Process again**). Adding `MEDIA_KEY_SECRET` later does not break older videos as long as `JWT_SECRET` stays the same. Set it before you change `JWT_SECRET`.

## Roles

| Role | Can do |
|---|---|
| Owner, super admin | everything |
| Content manager | courses, lessons, videos, exams, publishing, reports |
| Support manager | students, enrolments, retakes, reports |
| Staff | read only |

Certificates (revoke, reissue) and settings are limited to the owner and super admin. The server checks permissions on every request.

## Videos

1. The browser sends the file in 5 MB parts. An interrupted upload continues when the same file is chosen again.
2. The server checks size, type, checksum and content. MP4, M4V, MOV, WebM, MKV, AVI, MPEG and WMV are accepted.
3. A separate worker creates 360p, 720p and 1080p versions, as far as the original allows, and a thumbnail. It tries three times. After that, **Retry processing** starts it once more.
4. The result is an encrypted stream (HLS with AES-128) in private storage. MySQL holds only metadata and sealed keys.

Upload, processing and publishing are three separate states. A video that is ready is still invisible to learners until its lesson is published.

**Replacing a video** creates a new version. Learners keep the old one until the lesson is published again. Earlier versions, upload history and assignment history are kept, and an earlier version can be restored.

**Disk space:** plan about twice the size of the uploaded file. An upload is refused when the disk would become too full.

**Processing time** depends on the CPU. On shared hosting a one-hour video can take several hours, and it runs next to the website. For long videos, set the best quality to 720p in the settings, upload at quiet times, or use a VPS.

**Hosts that put idle apps to sleep:** Hostinger stops a Node app after five minutes without a request. While a video is processed, and during the 24 hours before a scheduled publication, the app opens its own `PUBLIC_SITE_URL/api/health` every two minutes to stay awake. If the app is restarted anyway, the video goes back into the queue and starts again. This does not count as a failed try.

### What the protection covers

- There are no public video addresses. Links are signed, tied to one learner and one playback session, and expire after a few minutes.
- The learner's name and email appear as a moving watermark.
- Playback runs on a limited number of devices at the same time (default 1). Unusual playback is logged.
- **No browser can fully prevent screenshots or screen recording.** The built-in player has no DRM. DRM (Widevine, FairPlay, PlayReady) needs a contract with a DRM provider. The stream format is the usual starting point for that.

## Learning rules

- A lesson is complete when the learner has watched enough of the video (default 90%) and passed the exam (default 80%). Each lesson can have its own values, or need only one of the two.
- Only parts that were really delivered and played count. Skipping forward gives no credit, and time counts no faster than the real playback speed.
- The next lesson opens on the server. Changing requests in the browser does not unlock it.
- The correct answers are never sent before the exam is handed in. After a failed attempt, only the score is shown.
- After a failed attempt the learner asks for a retake, and staff approve or reject it. One approval gives one attempt.
- Learning time is the validated playback time, not the time a tab is open.

## Versions

- Editing changes a draft. Learners see only published versions, and published versions never change.
- Each publication keeps who published it, when, and an optional note. An older version can be viewed and restored as a draft.
- When publishing, choose what happens to current learners: move them to the new version, or keep them on theirs.
- Learners who completed a course stay on the version they completed.
- An exam that a learner has started stays on the version of the first attempt, unless the person publishing chooses to use the new exam for approved retakes too.
- Unpublishing hides a lesson from everyone at once.
- Progress, exam attempts, certificates and audit entries are never deleted by editing, replacing, archiving or duplicating.

## Presentations

Add a PowerPoint or PDF under **Downloads for learners** in the lesson. Every .pptx, and a PDF with "presentation" or "slides" in its title or file name, appears as **Lesson presentation** right under the video. A PDF can also be opened in the browser. Other files are listed below the exam.

## Publishing module by module

Switch on **More lessons are coming** in the course details while lessons are still being added. Learners can take every published lesson, but nobody finishes the course and no certificate is issued. Learners always follow the newest version during this time, also when "keep" is chosen while publishing. When the last lesson is live, clear the setting and publish the course: learners who already did everything get their certificates then.

## Certificates

**Several certificates:** name one or more certificates in the course details, for example "Ixitek Sales Engineer" and "Ixitek Technical Support Engineer". Everyone who completes the course receives all of them, in one email. A course without names gives one certificate with the course name.

A certificate is issued when the last lesson is complete. It has a unique number, a PDF and a QR code that leads to `/university/verify/<number>`. The public page shows the name, course, date and whether the certificate is valid. Revoking and reissuing need a reason and are logged.

## Course files

**Course management → Course file** exports a course (texts, structure, exams) as JSON, and **Import course file** creates a new draft from one. Videos are not included. Course files contain the correct answers, so do not commit them to this repository.

## Backup and recovery

The automatic database backups contain courses, progress, exams and certificates. **They do not contain videos.** Back up `STORAGE_DIR/university` separately, together with `MEDIA_KEY_SECRET`.

To recover:

1. Restore the database (see [`DEPLOYMENT.md`](DEPLOYMENT.md), Operations).
2. Copy `STORAGE_DIR` back and set the same `MEDIA_KEY_SECRET`.
3. Run **University settings → Check stored videos**. It lists every video with a missing original or stream. If the original is there, process the video again. If not, upload it again.

## Tests

`npm test --prefix ixitek-backend` includes `test/university.test.js`: uploads, processing, encryption, playback, watch credit, exams, retakes, versions, certificates, reports and permissions, against a real MySQL database and real ffmpeg.
