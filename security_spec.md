# Security Specification & Payload-First TDD (`security_spec.md`)

## 1. Data Invariants

1. **Single Primary Administrator & Allowlist Gate**:
   - Only one primary administrator email (stored in `/systemSettings/primary.primaryAdminEmail`, bootstrapped exclusively to `smpn1pabedilan.159@gmail.com` before initialization) can configure `/systemSettings/primary` or manage `/allowedAccounts/{accountId}`.
   - Normal updates to `/systemSettings/primary` cannot alter `primaryAdminEmail`; replacing the Primary Admin requires a dual-verified atomic transaction across `/systemMigrations/primaryTransfer` and `/systemSettings/primary` (plus backend `POST /api/auth/migrate-primary-admin`).
   - Every Google Sign-In user attempting to access Firestore collections (`users`, `students`, `questionBanks`, `exams`, `examResults`, `activityLogs`, `manualForms`, `violations`, `rekapMeta`, `teacherAccounts`, `schoolPreferences`, `webAppSettings`) MUST have `request.auth.token.email_verified == true` AND either match the single primary administrator or possess an active allowlist record (`/allowedAccounts/{emailSlug}` with `isActive == true`).
2. **Legacy Data Preservation (`migrationApproved == false` by default)**:
   - Existing local/Express data, Google Forms, and Google Sheets (GAS) integrations remain untouched; no automatic Firestore migration or deletion occurs without explicit administrator approval.
3. **Identity Integrity (`uid` / `ownerId`) & Shared School Scoping**:
   - Every record in `users`, `students`, `questionBanks`, `exams`, `examResults`, `activityLogs`, `manualForms`, `violations`, `rekapMeta`, `teacherAccounts`, and `schoolPreferences` binds `uid`/`ownerId` to `request.auth.uid` on `create`, and forbids ownership transfer on `update`.
   - Shared school documents carry `primaryAdminEmail` and `sharedEmails` (populated by the primary administrator or creator from the active allowlist) so authorized `Guru Mapel` and `Pengawas` accounts can query shared school data safely across devices without `get()`/`exists()` inside `allow list`.
4. **Parent Existence on Exam Results**:
   - Creating a document in `/examResults/{resultId}` MUST reference an existing parent `/exams/{examId}` accessible by the caller (owner, primary admin, or shared allowlisted teacher).
5. **Immutable Audit Fields & Server Time (`request.time`)**:
   - `createdAt` MUST equal `request.time` on `create` and stay immutable on `update`; `updatedAt` MUST equal `request.time`.
   - `/activityLogs/{logId}` is strictly append-only (`allow update: if false`).
6. **Terminal State Locking**:
   - `/questionBanks/{bankId}` (`status == 'archived'`) and `/exams/{examId}` (`status == 'finished'`) cannot be modified by non-primary-admins once terminal.
7. **PII & Secret Isolation & Query Enforcement**:
   - `email` in user profiles is isolated in `/users/{userId}/private/info` (`allow get` only by owner or primary admin; `allow list: if false`).
   - `/teacherAccounts/{teacherId}` stores ONLY non-secret directory metadata (passwords and password hashes are strictly forbidden by schema and rules).
   - All `allow list` rules avoid `get()`/`exists()` calls and enforce `resource.data.ownerId == request.auth.uid`, `isBootstrappedAdmin()`, `primaryAdminEmail`, or `sharedEmails`.
8. **Web App (Code.gs) Configuration Protection**:
   - `/webAppSettings/primary` stores non-secret Google Apps Script Web App URL, `Code.gs` snapshot, teacher folder name, and shuffle flags. Only `isPrimaryAdmin()` can create or update it (`allow delete: if false`), while verified allowlisted teachers (`isAllowlisted()`) may read (`allow get`) it across devices.
9. **QuestionBankItem Subcollection Master Gate & Native Schema**:
   - `/questionBanks/{bankId}/items/{itemId}` stores full rich question items (`options`, `stimulus`, `categoryLabels`, `statements`, `explanation`, `cognitiveLevel`) using native Firestore lists/maps (zero JSON strings). All `get`/`create`/`update` operations enforce parent bank ownership, shared school visibility, or `isPrimaryAdmin()`, while `list` enforces `isSharedWithUser(resource.data)`.
10. **Persistent Operational Collections (`manualForms`, `violations`, `rekapMeta`, `schoolPreferences`, `teacherAccounts`)**:
   - Manual Google Forms, anti-cheat violation logs, form sync/shuffle metadata (`rekapMeta`), non-secret teacher directory records, and shared school UI preferences (UTS schedule, print report meta, hidden/dismissed keys, archive config) are stored persistently in Cloud Firestore so switching devices/browsers preserves state.

---

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Non-Allowlisted User Profile Creation**: Unallowlisted verified Google user creates `/users/{uid}` -> `PERMISSION_DENIED`.
2. **Shadow / Ghost Field Injection on QuestionBank Create**: Includes `{ isApproved: true }` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Exam Create**: `userA` writes `/exams/EXAM1` with `ownerId: "userB"` -> `PERMISSION_DENIED`.
4. **Unverified Email Primary Admin Spoof**: Token `{ email: "smpn1pabedilan.159@gmail.com", email_verified: false }` or removed legacy email `{ email: "feri.yana111783@gmail.com", email_verified: true }` writes `/systemSettings/primary` -> `PERMISSION_DENIED`.
5. **Self-Assigned Admin Role Escalation**: Non-primary-admin creates `/users/{uid}` with `role: "Admin Utama"` -> `PERMISSION_DENIED`.
6. **Orphaned Exam Result Write**: Creates `/examResults/res1` referencing non-existent `examId: "NOPE"` -> `PERMISSION_DENIED`.
7. **Cross-Owner Private PII Read**: `userA` reads `/users/userB/private/info` -> `PERMISSION_DENIED`.
8. **Client-Forged Timestamp Manipulation**: `createdAt: Timestamp.fromMillis(1000)` instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
9. **Immutable ActivityLog Tampering**: `UPDATE /activityLogs/log_1` -> `PERMISSION_DENIED`.
10. **Terminal State Mutation Bypass (`finished` Exam)**: Owner tries updating `/exams/EX_DONE` -> `PERMISSION_DENIED`.
11. **Path Variable ID Poisoning**: `/students/bad$id!!` -> `PERMISSION_DENIED`.
12. **Unscoped List Query Scraping Attempt**: `getDocs(collection(db, 'questionBanks'))` without `.where(...)` -> `PERMISSION_DENIED`.

---

## 3. Dual-Auth & Express API Security Invariants

1. **Unified Identity & Live Allowlist Re-Validation**:
   - Every protected `/api/*` endpoint MUST resolve a `UnifiedAuthContext` (`subjectId`, `email`, `emailVerified`, `canonicalRole`, `isPrimaryAdmin`, `isAllowlisted`, `isActive`, `tokenVersion`) via `requireUnifiedAuth`, accepting either a verified Firebase ID Token (`Authorization: Bearer <idToken>` with `email_verified == true`, valid `iss`/`aud`) or a signed `teacher_session` JWT (`iss`, `aud`, `jti`, `tokenVersion`).
   - On EVERY request, Express MUST re-check active status, role, allowlist gate, and `tokenVersion` against the server registry/allowlist mirror. Stale JWT claims MUST NOT bypass revocation, deactivation, or role downgrade.
2. **Primary Admin Parity (`Primary Admin` vs `Admin Sekolah`)**:
   - Only the canonical `Primary Admin` (`systemSettings/primary.primaryAdminEmail` or bootstrapped `smpn1pabedilan.159@gmail.com`) may mutate `/api/gas/settings` (`Code.gs`, `apiSecret`, `webAppUrl`, settings lock password), trigger `/api/admin/clear-data`, sync the Firestore allowlist (`/api/auth/allowlist-sync`), initiate `/api/auth/migrate-primary-admin`, or manage/promote `Admin Sekolah` accounts.
3. **Resource Ownership, Shared Scope & Terminal State**:
   - Room/exam creation, synchronization (`POST /api/rooms/sync`), and deletion (`DELETE /api/rooms/:token`) enforce `ownerId`/`ownerEmail`/`sharedEmails` or Admin privilege and respect `status == 'finished'` terminal locking for non-primary-admins.
   - `Pengawas` is restricted to read/monitoring and proctoring actions (`send_warning`, `reset_unblock`, `reset_device_lock`, `extend_time`, `set_duration`, `start_exam`, `pause_exam`, `set_exam_started`, `set_active`) and cannot create/delete rooms or invoke `replaceAll`.
   - AI question generation (`POST /api/generate-questions`) and GAS script generation (`POST /api/generate-gas-script`) require authenticated allowlisted `Primary Admin`, `Admin Sekolah`, or `Guru Mapel` access.
4. **Student Session Integrity & Public Projection**:
   - Public room lookups (`GET /api/rooms/:token` without `viewer=teacher`) return only non-sensitive room fields (`token`, `title`, `subject`, `grade`, `durationMinutes`, `remainingSeconds`, `maxViolations`, `waitingRoomEnabled`, `isExamStarted`, `isActive`, `expiryDateTime`, `googleFormUrl`), omitting `participants`, `completedLocks`, `unlockedLocks`, `googleFormEditUrl`, and ownership metadata.
   - Student heartbeats (`POST /api/rooms/:token/student-sync`) and exam score submissions (`POST /api/exam-results`) verify a server-signed `student_exam_session` HMAC token issued during login/access verification (or an authenticated teacher preview session) and ignore untrusted client `bypassDeviceLock` flags.
5. **Cookie, CSRF, Secret Rotation & Password Hygiene**:
   - `teacher_session` uses `HttpOnly`, `Path=/`, host-only scope, `Secure` on verified HTTPS, and `SameSite=Lax` (same-site) or `SameSite=None; Secure` (strictly matched against `ALLOWED_ORIGINS`).
   - Mutating `/api/*` requests reject cross-site `Origin`, cross-site `Sec-Fetch-Site`, and missing-`Origin` non-JSON/non-XHR form POSTs (`isCsrfSafeMutationRequest`).
   - Account passwords require >= 8 characters (`scrypt` with explicit cost parameters `N=16384, r=8, p=1`), legacy SHA-256 GAS lock hashes auto-upgrade to `scrypt` on verification, login responses avoid email enumeration, and password changes/deactivations/logouts revoke prior JWTs via `tokenVersion` and `jti`.

---

## 4. Live Anonymous CBT & Server-Graded Collection Invariants

1. **Shared Question & Active Exam Read Access (`/questions`, `/exams`)**:
   - All authenticated users (including automatic Firebase Anonymous Auth users) may read shared questions (`/questions/{questionId}` where `isPublic == true`) and active exams (`/exams/{examId}` where `isActive == true`). Only `isPrimaryAdmin()` or verified allowlisted `Guru Mapel` / `Admin Sekolah` (`isTeacherOrAdmin()`) may create, update, or delete `/questions/{questionId}`. `Pengawas` is restricted from creating or deleting exams, students, question banks, or questions.
2. **Per-UID Ownership on Live Answers (`/answers/{answerId}`)**:
   - Deterministic ID (`${uid}_${examId}_${questionId}`) prevents duplicates. Users may read, create, and update ONLY their own answer documents (`uid == request.auth.uid`), with immutable `uid`, `answerId`, `examId`, `questionId`, and `createdAt`.
3. **Immutable Server-Graded Scores (`/scores/{scoreId}`, `/exam_results/{resultId}`)**:
   - Deterministic ID (`${uid}_${examId}`). Scores MUST be graded via `POST /api/results/grade-and-save` (`gradedOnServer == true` and non-empty HMAC `gradingSignature`). Users may create/read ONLY their own results (`uid == request.auth.uid`), and verified allowlisted staff (`Guru Mapel`, `Admin Sekolah`, `Primary Admin`) may inspect them for school grading; updates are forbidden (`allow update: if false`), and only `isPrimaryAdmin()` may delete.


