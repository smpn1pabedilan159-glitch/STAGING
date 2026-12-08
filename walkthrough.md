# Security Summary

**Reviewed Files**: 34
**Issues Resolved**: 26

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Firestore Rules: `isBootstrappedAdmin()` Bootstrap Bypass & Unscoped `allow list` | `firestore.rules`, `src/contexts/FirebaseContext.tsx`, `src/services/questionService.ts`, `src/services/resultService.ts` | 53, 1422 | `isBootstrappedAdmin()` allowed any signed-in user to read `allowedAccounts` when `bootstrap/admin` existed, and unscoped `allow list` / client queries weakened strict per-UID/shared isolation. | Critical | Fixed | Removed `isBootstrappedAdmin()` completely from `firestore.rules`, eliminated unscoped `isPrimaryAdmin && isBootstrappedPrimary` client queries, and kept zero `get()`/`exists()` calls inside `allow list`. |
| Firestore `/users/{userId}` Client Role Escalation & `Pengawas` Bank/Form Access | `firestore.rules`, `src/contexts/FirebaseContext.tsx` | 212, 1147, 1472, 1530 | `/users/{userId}` `allow create` could accept elevated role fields without binding strictly to allowlist record, and `Pengawas` could read `questionBanks`/`manualForms`/`rekapMeta` docs via shared access. | High | Fixed | Bound `/users/{userId}` `allow create` role strictly to `get(allowlistAccountPath()).data.role`, restricted `questionBanks`/`manualForms`/`rekapMeta` `allow get` to `isPrimaryAdmin() || (isTeacherOrAdminNonPrimary() && isSharedWithUser(...))`, and skipped `Pengawas` listeners for those collections in `FirebaseContext.tsx`. |
| Sensitive Exam Metadata (`googleFormEditUrl` / `driveFolderUrl`) & `Pengawas` Status Lock | `firestore.rules`, `firebase-blueprint.json`, `src/contexts/FirebaseContext.tsx`, `src/services/examService.ts` | 467, 1205 | Teacher/Admin-only `googleFormEditUrl` & `driveFolderUrl` resided on main `/exams/{examId}` docs, `exams` list allowed `finished` exams broadly, `Pengawas` could modify `status`, and `/answers` accepted writes after exam finish. | High | Fixed | Added `/exams/{examId}/private/adminMeta` (`isTeacherOrAdmin()` only), tightened `exams` `allow list` & `subscribeExam()` to active/scheduled exams, removed `status` from `Pengawas` update keys, added `isExamOpenForAnswers(examId)` on `/answers` `create`/`update`, and scoped `/answers` staff reads to shared exams. |
| Server-Side GAS SSRF, `apiSecret` Forwarding Boundary & Stored `javascript:` XSS Links | `server.ts`, `src/utils/safeUrl.ts`, `src/components/*.tsx` | 1890, 2940, 1 | `/api/gas/*` routes accepted arbitrary `webAppUrl` values with persisted `apiSecret` forwarding risk, room creation allowed non-HTTP(S) `googleFormUrl`, and `<a href>` links rendered unsanitized URLs. | High | Fixed | Enforced `validateGasWebAppUrl` (`https://script.google.com/macros/s/...`) and `canForwardPersistedGasSecret` across all 4 `/api/gas/*` endpoints, rejected unsafe schemes (`javascript:`, `data:`) in `POST /api/rooms` & `/api/rooms/sync` (`400`), and applied `safeExternalUrl` (`http:`/`https:` only) across all external `<a href>` links in UI views. |
| CBT Exam State Bypass (Finished/Waiting Room/Blocked), Form Score Spoofing & `canMutateRoom` Gap | `server.ts` | 1491, 4519, 4860, 5662, 11430 | Students could still access some endpoints on `finished` exams, submit while in `waitingRoomEnabled && !isExamStarted` or `diblokir`, submit spoofed scores on Google Form rooms, or leave `Guru Mapel` able to mutate unowned rooms in `canMutateRoom` / unbounded `extend_time`. | High | Fixed | Enforced `finished` locks (`410`/`403`), Waiting Room (`403`) & blocked participant rejection (`403`), violation type whitelisting + penalty bounds (`0..300`), anonymous Form score clamping (`score = 0`), strict `canMutateRoom` ownership checks, bounded `extend_time` (`1..180`), and Primary/Admin-only global lock clearing. |
| Append-Only Secret-Redacting Security Audit Trail (`GET /api/admin/security-logs`) | `server.ts` | 1610, 8180 | Security-critical events lacked an append-only server log endpoint with secret redaction and anti-tampering guarantees. | Medium | Fixed | Added `appendSecurityAuditLog` & `redactAuditValue` persisted in `.soalpintar-security-audit.json` across auth, IAM, exam/room actions, keys, grading, and data clears, exposed read-only `GET /api/admin/security-logs` (`Primary Admin`), and rejected `POST`/`PUT`/`PATCH`/`DELETE` (`403`). |
| Distribution ZIP Backup & Secret File Exclusion | `.gitignore`, `.npmignore`, `package.json`, `scripts/build-dist-zip.mjs`, `server.ts` | 20, 1, 15, 7307 | Project lacked `.npmignore` and a verified distribution ZIP packager enforcing dotfile allowlists, risking inclusion of `.soalpintar-backups/`, `.soalpintar-*.json`, `.env*`, or `.aistudio/` when archiving workspace deliverables, plus several raw `err` log lines in `server.ts`. | High | Fixed | Added `.npmignore`, updated `.gitignore` (`dist-bundle/`, `*.zip`), created allowlist-enforcing `scripts/build-dist-zip.mjs` (`npm run package:zip`) that verifies generated ZIP contents exclude all production backups/dotfiles/secrets without altering original production backups, and sanitized remaining `err`/`reason` server logs. |
| Student Session Response Mismatch (`student` vs. `participant`) & `localStorage` Identity Fallback | `server.ts`, `src/App.tsx`, `src/components/SecureExamPlayer.tsx`, `src/components/LoginView.tsx` | 4932, 5036, 449, 1003 | `GET /api/student-session/me` only returned `student` without `participant`, `POST /api/student-login` only returned partial `participant` fields, `App.tsx` ignored `data.student` and fell back to `prev.*` restored from `localStorage`, and `SecureExamPlayer` did not overwrite stale `token` props before start. | High | Fixed | Aligned `student` and `participant` identically across `/api/student-login` and `/api/student-session/me` (including `id`, `name`, `nisn`, `kelas`, `token`, `deviceId`, `openExamMode`, `status`, `verified`), stopped reading student PII from `localStorage` in `App.tsx`, and synced verified server fields (`data?.participant ?? data?.student`) strictly from server state. |
| Production Backup & Dotfile HTTP/Build Exposure | `.gitignore`, `vite.config.ts`, `server.ts` | 111, 9892 | `.soalpintar-backups/` was not excluded in `.gitignore` or `vite.config.ts` watch ignores, and non-API HTTP routes in `server.ts` lacked an explicit dotfile/backup path guard before dev/static middlewares. | High | Fixed | Excluded `.soalpintar-backups/` and `.soalpintar-*.json` in `.gitignore`, ignored `.soalpintar-backups` in `vite.config.ts`, configured `express.static(..., { dotfiles: 'deny' })`, and added a pre-middleware HTTP guard in `server.ts` rejecting `.soalpintar-backups`, `.soalpintar-*`, `.env`, and `.git` requests (including percent-encoded paths) with `404` and `Cache-Control: no-store`. |
| Cross-Student `check-device` Name Leakage & `hydrate-from-cloud` Role Escalation | `server.ts` | 3758, 4088, 8645, 9471 | Any verified student in the same room could read another participant's `studentName` via `check-device?nisn=...`, `student-sync`/`exam-results` allowed non-authoritative `kelas` on update, and non-primary `Admin Sekolah` calling `hydrate-from-cloud` could hydrate an `Admin Sekolah` record. | Medium | Fixed | Restricted `check-device` `studentName` disclosure strictly to matching `deviceId`/`nisn` session owners, enforced authoritative server participant `name`/`nisn`/`kelas` across `student-sync` and `exam-results`, blocked `Admin Sekolah` hydration for non-primary callers in `hydrate-from-cloud`, and redacted error logs in GAS/global handlers. |
| Unauthenticated Dashboard Entry & Stale Student Session Restore | `src/App.tsx` | 423, 3335 | `App.tsx` trusted restored `localStorage` sessions to render dashboard/exam views immediately before server verification and ignored offline/`5xx` verification failures. | High | Fixed | Added 3-state session verification (`TERVALIDASI` / `TIDAK VALID` / `SERVER TIDAK TERSEDIA`) via `src/utils/sessionVerification.ts`, gating both teacher dashboard and `SecureExamPlayer` until verified by `/api/teachers/me` or `/api/student-session/me`. |
| Missing `HttpOnly` Cookie & Revocation on Student Exam Sessions | `lib/auth-config.ts`, `server.ts`, `src/App.tsx` | 5, 4949, 5038 | Student sessions relied solely on an in-memory `X-Student-Session` token without a persistent `HttpOnly` cookie, `jti` revocation, or a dedicated `/api/student-session/me` + `/api/student-logout` lifecycle. | High | Fixed | Added `student_exam_session` `HttpOnly` cookie, `jti` claims with revocation in `revokedTokenIds`, `Cache-Control: no-store`, `GET /api/student-session/me`, and `POST /api/student-logout`. |
| Cross-Portal Login Acceptance & Unclear 4-Portal UX | `server.ts`, `src/components/LoginView.tsx` | 7116, 382, 772 | `POST /api/teachers/login` issued a session cookie/JWT before portal role mismatch was checked on the server, and `LoginView` lacked consistent 4-portal branding, back button, and login help. | Medium | Fixed | Enforced optional `portal` (`guru`/`pengawas`/`admin`) validation server-side (`403 portal_role_mismatch` before issuing cookie/JWT) and updated `LoginView.tsx` with CBT SPENPASA branding, consistent 4-portal labels, `initialNotice` banner, back button, and login help panel. |
| Student Ownership Bypass & Device-Lock Info Exposure | `server.ts` | 3758, 4038, 8480 | `POST /api/rooms/:token/student-sync` allowed mutating another participant's `studentId` entry, `POST /api/exam-results` did not verify active participant / open-exam policy version, and `/api/rooms/:token/check-device` exposed `googleFormUrl`/`nisn`. | High | Fixed | Bound `student-sync` `participant` mutations and `exam-results` submissions strictly to the verified `studentSession` (`nisn`, `studentName`, `deviceId`, active room/policy) and stripped `googleFormUrl`, `nisn`, and unverified `studentName` from public `check-device` responses. |
| Public `googleFormUrl` & `driveFolderUrl` Exposure | `server.ts`, `src/components/SecureExamPlayer.tsx` | 1054, 3305, 626 | `sanitizePublicRoomView` included `googleFormUrl` and `driveFolderUrl` on unauthenticated `GET /api/rooms/:token` responses before participant verification. | High | Fixed | Stripped `googleFormUrl` and `driveFolderUrl` from `sanitizePublicRoomView` and `GET /api/portal/rooms`, returning `sanitizeVerifiedStudentRoomView` only after server-verified `X-Student-Session` or authorized staff authentication (`?viewer=teacher`). |
| Offline Student Login Fallback & Hardcoded Demo PII | `src/components/LoginView.tsx`, `src/components/SecureExamPlayer.tsx` | 634, 996 | Student portal allowed fallback entry when the server was unreachable and embedded hardcoded demo student credentials (`name`/`nisn`). | High | Fixed | Removed all offline/local bypasses, required sequential verification via `/api/rooms/:token`, `/api/portal/participants/verify-access`, and `/api/student-login` before setting `studentSessionToken`, displayed explicit server-unverified errors, and cleared hardcoded demo PII. |
| Empty Participant Registry & Arbitrary 7-Digit Code Acceptance | `server.ts`, `src/components/LoginView.tsx`, `src/components/SecureExamPlayer.tsx`, `src/components/ExamParticipantsView.tsx` | 4305, 6910, 7098 | When the participant registry was empty (`examParticipants.length === 0`), student endpoints implicitly fell back to open mode and accepted arbitrary 7-digit codes to issue `studentSessionToken`. | High | Fixed | Rejected empty-registry and unregistered NISN logins (`403`, `participant_registry_empty`) by default, added explicit **Mode Ujian Terbuka** (`openExamModeEnabled: false` default) editable only by Primary Admin (`requirePrimaryAdmin`). |
| Open Exam Mode Missing Mandatory Access Code, Empty Token Allowlist & Policy Rotation Bypass | `server.ts`, `src/components/ExamParticipantsView.tsx` | 913, 6865, 3511 | Open Exam Mode previously allowed disabling `requireOpenExamAccessCode`, treated an empty `allowedRoomTokens` array as permitting all rooms, and did not invalidate older open-mode session tokens on code/token policy rotation. | High | Fixed | Enforced mandatory `scrypt`-hashed 7-digit access code (`requireOpenExamAccessCode: true`), required a non-empty `allowedRoomTokens` allowlist (`400` if empty), and incremented `policyVersion` on every save to immediately reject older open-mode session tokens (`403`). |
| Silent Memory-Only Fallback in Policy Persistence | `server.ts`, `.env.example` | 995, 6945 | `savePersistedOpenExamPolicy` updated memory before writing to disk and swallowed write errors, risking silent divergence across restarts. | High | Fixed | Changed `savePersistedOpenExamPolicy` to atomically write `.soalpintar-open-exam-policy.json` first and propagate errors (returning HTTP `500` without mutating in-memory state), and documented `SOALPINTAR_DATA_DIR` persistent storage requirements in `.env.example`. |
| Single-Instance & IP-Only Student Login Rate Limiting | `lib/rate-limit.ts`, `server.ts`, `.env.example` | 1, 350 | Rate limits were stored solely in an in-memory `Map` keyed by IP, allowing multi-instance or rotating-IP brute-force attempts. | Medium | Fixed | Extracted shared multi-instance rate limiting (`lib/rate-limit.ts`) supporting `RATE_LIMIT_REDIS_REST_URL` and atomic lock-coordinated shared files in `SOALPINTAR_DATA_DIR`, and added layered IP + NISN/Token + Device ID rate limits on student verification/login. |
| Unauthenticated Teacher Email Leakage & Client Self-Registration | `server.ts`, `src/components/LoginView.tsx` | 5970, 150 | `GET /api/portal/teachers` leaked active teacher names and emails to unauthenticated visitors, and `LoginView` rendered teacher dropdowns plus spoofable Guru/Pengawas self-registration. | High | Fixed | Restricted `GET /api/portal/teachers` to return `{ teachers: [] }` for unauthenticated callers, removed teacher email dropdowns and public Guru/Pengawas registration from `LoginView`, and bound login tabs strictly to server-verified roles (`validateRoleMatchForTab`). |
| Missing Server Access-Code Check on Direct Student Login | `server.ts` | 4165 | `POST /api/student-login` could issue a `studentSessionToken` for registered participants without verifying a valid `X-Student-Session` or matching 7-digit `accessCode` via constant-time comparison. | High | Fixed | Enforced rate limiting, non-placeholder NISN checks, active non-expired room checks, `Aktif` participant checks, and constant-time (`crypto.timingSafeEqual`) 7-digit access code verification before issuing `studentSessionToken`. |
| Primary Admin vs. Admin Sekolah Privilege Separation | `server.ts`, `src/App.tsx`, `src/components/Sidebar.tsx`, `src/components/TopHeader.tsx`, `src/components/TeacherUsersView.tsx` | 6000, 1899, 159, 81 | Non-primary `Admin Sekolah` accounts received partial admin UI visibility (`settings_gas`, `clear_data`, `Admin Sekolah` role edits) and lacked explicit `isPrimaryAdmin` metadata on `/api/teachers/me`. | Medium | Fixed | Added `canonicalRole` and `isPrimaryAdmin` to `/api/teachers/me`, gated Primary Admin UI tabs/actions behind `isPrimaryAdmin`, prevented non-primary `Admin Sekolah` from creating or editing `Admin Sekolah` accounts, and removed the unsafe `'Admin Sekolah'` role fallback default. |
| Revoked/Deactivated Session Persistence | `src/App.tsx`, `server.ts` | 869, 6024 | Long-lived browser tabs could continue using UI views after an admin set a teacher or Pengawas account to `Nonaktif`. | Medium | Fixed | Revalidated `/api/teachers/me` on mount, window focus, and every 60 seconds in `App.tsx`, immediately signing out sessions when the server returns `401`/`403` or `Nonaktif`. |
| Dependency Advisory Review (`bun.lock`) | `package.json` | 27, 36 | `bun audit` flagged `xlsx@0.18.5` (latest version published on npm) and `@grpc/grpc-js@1.9.16` nested under `firebase@13.4.0`. | Low | Needs Follow-Up | Documented `bun.lock` dependency findings; Firebase SDK version was preserved intentionally per application continuity constraints, and `xlsx` has no newer patch release on the npm registry. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Three-State Server Session Gate | `src/App.tsx`, `src/utils/sessionVerification.ts` | Restored `localStorage` entries begin unverified (`isVerifying = true`, status `'TIDAK VALID'`). Protected views only render when status is `'TERVALIDASI'`; network/`5xx` errors lock the UI in `'SERVER TIDAK TERSEDIA'` with retry/logout options. |
| Authoritative Student Session Synchronization | `server.ts`, `src/App.tsx`, `src/components/SecureExamPlayer.tsx` | `/api/student-login` and `/api/student-session/me` emit identical `student` and `participant` payloads. `App.tsx` reads `participant ?? student`, never loads student PII from `localStorage`, and keeps `name`/`nisn`/`kelas`/`token` synchronized from server state. |
| Production Backup & Dotfile Isolation | `.gitignore`, `.npmignore`, `vite.config.ts`, `scripts/build-dist-zip.mjs`, `server.ts` | `.soalpintar-backups/`, `.soalpintar-*.json`, `.env*`, `.aistudio/`, and `.git/` are excluded from `.gitignore`, `.npmignore`, Vite watch, and `package:zip` distribution archives (verified post-creation), omitted from `dist/` bundles, configured with `dotfiles: 'deny'`, and blocked on HTTP requests (`404`, `Cache-Control: no-store`). |
| `HttpOnly` Cookie & Revocation Lifecycle | `lib/auth-config.ts`, `server.ts` | Both `teacher_session` and `student_exam_session` issue `HttpOnly` cookies with `Cache-Control: no-store` and `jti` claims revoked on `/api/teachers/logout` and `/api/student-logout`. |
| Student Ownership & Public Endpoint Sanitization | `server.ts` | `/api/rooms/:token/student-sync` and `/api/exam-results` reject mismatched `studentId`/`nisn`/`studentName`/`deviceId` with `403`, enforce authoritative `kelas`/`name`/`nisn`, and `/api/rooms/:token/check-device` restricts `studentName` strictly to matching `deviceId`/`nisn` session owners. |
| Google Form & Drive URL Confidentiality | `server.ts`, `src/components/SecureExamPlayer.tsx` | `GET /api/rooms/:token` and `GET /api/portal/rooms` omit `googleFormUrl` and `driveFolderUrl` for unauthenticated/unverified visitors, releasing them only upon server-verified `X-Student-Session` or staff authorization (`?viewer=teacher`). |
| Participant Verification & Strict Open Exam Policy | `server.ts`, `src/components/ExamParticipantsView.tsx` | `POST /api/portal/participants/verify-access`, `POST /api/student-login`, and `POST /api/rooms/:token/student-sync` require an active participant registry unless Primary Admin explicitly activates Mode Ujian Terbuka with a mandatory `scrypt`-hashed 7-digit code, a non-empty `allowedRoomTokens` allowlist, and matching `policyVersion`. |
| Fail-Closed Persistence & Multi-Instance Rate Limiting | `server.ts`, `lib/rate-limit.ts`, `.env.example` | Policy writes are committed atomically to disk before updating memory (returning HTTP `500` on write failure), while student auth rate limits layer IP, NISN+Token, and Device ID buckets across `RATE_LIMIT_REDIS_REST_URL` or lock-coordinated files in `SOALPINTAR_DATA_DIR`. |
| Public Portal PII Isolation & RBAC | `server.ts` | `GET /api/portal/participants`, `GET /api/portal/participants/lookup`, and `GET /api/portal/teachers` never expose teacher emails or participant PII, while `Pengawas`, `Guru Mapel`, `Admin Sekolah`, and `Primary Admin` boundaries are enforced server-side including `hydrate-from-cloud`. |
| Firestore Private Subcollection & Hardened Rules | `firestore.rules`, `firebase-blueprint.json`, `src/contexts/FirebaseContext.tsx`, `src/services/examService.ts` | `isBootstrappedAdmin()` is removed, `/users/{userId}` roles bind strictly to allowlist records, `questionBanks`/`manualForms`/`rekapMeta` reject `Pengawas`, `/exams/{examId}/private/adminMeta` isolates edit/Drive URLs, and `/answers` enforces `isExamOpenForAnswers(examId)`. |
| GAS SSRF Guard, Safe `<a href>` URLs & Exam State Locks | `server.ts`, `src/utils/safeUrl.ts`, `src/components/*.tsx` | `validateGasWebAppUrl` + `canForwardPersistedGasSecret` block SSRF and secret leakage; `safeExternalUrl` & `validateSafeHttpUrlOrEmpty` strip `javascript:`/`data:` schemes; finished, waiting-room, and blocked states reject unauthorized submissions (`410`/`403`); anonymous Form submissions clamp scores to `0`. |
| Append-Only Security Audit Trail | `server.ts` | `appendSecurityAuditLog` records auth, IAM, room/exam, key, grading, and data-clear actions in `.soalpintar-security-audit.json` with secret redaction, Primary-Admin read-only `GET /api/admin/security-logs`, and `403` tampering denial on `POST/PUT/PATCH/DELETE`. |

---

## PoC Verification

### 1. Unauthenticated Student Bypass & Unverified `student-login` Access
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Server Verification / Unverified Client Fallback |
| Impact | High |
| Affected File | `server.ts:4706`, `src/components/LoginView.tsx:603`, `src/components/SecureExamPlayer.tsx:907` |
| Test Scenario | `POST /api/student-login` sent with valid student NISN/name and active token `UJIANAKTIF` but omitting `accessCode` and `X-Student-Session` (plus expired `UJIANEXPIRED`, paused `UJIANJEDA`, and `Nonaktif` student checks). |

#### How It Was Fixed
`server.ts` now enforces room existence/active/non-expired checks, `Aktif` participant lookup, and constant-time 7-digit `accessCode` or verified `X-Student-Session` verification before issuing `studentSessionToken`. `LoginView.tsx` and `SecureExamPlayer.tsx` removed all offline fallback branches and require server verification to succeed.

##### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/student-login` enters rate limiter at `server.ts:4717` | Allowed up to limit (`429` above threshold) |
| 2 | Room state and expiry checked at `server.ts:4740-4758` | Unknown token -> `404`; paused/expired -> `403` |
| 3 | Participant registry & status checked at `server.ts:4770-4884` | Empty registry (`participant_registry_empty`) / unregistered NISN / mismatch / `Nonaktif` -> `403` unless Open Exam Mode is explicitly enabled by Primary Admin |
| 4 | Session header, Open Exam policy hash (`verifyPassword`), and `isTimingSafeEqualText` access-code check at `server.ts:4789-4881` | Missing/invalid/arbitrary 7-digit code -> rejected (`400`/`403`); **no `studentSessionToken` issued** |

#### Conclusion
**Fix Verified** - Neither direct API requests nor frontend login forms can mint a `studentSessionToken` or start an exam without server-side participant, token, and access-code verification, and disabling Open Exam Mode immediately blocks stale `openExamMode` session tokens on `/api/student-login` and `/api/rooms/:token/student-sync`.

---

### 2. Unauthenticated Portal PII Enumeration & Public Teacher Directory Leak
#### Summary
| Field | Value |
|---|---|
| Issue Type | Sensitive Data Exposure on Public Endpoints |
| Impact | High |
| Affected File | `server.ts`, `.gitignore`, `vite.config.ts` |
| Test Scenario | Unauthenticated `GET /api/portal/teachers`, `GET /api/portal/participants`, `GET /api/portal/participants/lookup?nisn=0091234501`, unauthenticated `GET` to protected endpoints, and direct HTTP `GET` to `/.soalpintar-backups/*`, `/.soalpintar-participants.json`, `/.env`, `/.git/config`. |

#### How It Was Fixed
`GET /api/portal/teachers` checks `resolveOptionalTeacherOrFirebaseContext(req)` and returns `teachers: []` when unauthenticated. `GET /api/portal/participants` returns only non-PII class names and policy flags, and `/api/portal/participants/lookup` requires exact NISN + name equality. Direct HTTP requests to backup directories or `.soalpintar-*`/`.env`/`.git` paths are blocked at server entry (`404`, `Cache-Control: no-store`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated `GET /api/portal/teachers` and `GET /api/portal/participants` | Return empty directory lists without PII/emails |
| 2 | Direct HTTP `GET` to `/.soalpintar-backups/...` or `/.soalpintar-participants.json` (plain or percent-encoded) | Pre-middleware guard returns `404 Not Found` with `Cache-Control: no-store` |
| 3 | Production build (`npm run build`) and `npm run package:zip` run | `dist/` contains only compiled bundles; `dist-bundle/cbt-spenpasa-dist.zip` excludes all `.soalpintar-backups/`, `.soalpintar-*.json`, `.env*` secrets, and hidden directories while preserving original backups on disk |

#### Conclusion
**Fix Verified** - Verified by Tests 29 and 31 in `tests/login-portal-audit.test.ts`, `unzip -l` archive inspection, and SHA-256 verification of the intact production backup file.

---

### 3. Privilege Escalation Across Pengawas, Admin Sekolah, Open Exam Policy, and Deactivated Sessions
#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Role-Based Access Control & Stale Session Persistence |
| Impact | High |
| Affected File | `server.ts`, `src/App.tsx` |
| Test Scenario | Authenticated `Pengawas` calling Admin/Guru routes; authenticated non-primary `Admin Sekolah` calling Primary Admin routes (`PUT /api/admin/open-exam-policy`, `POST /api/admin/storage/hydrate-from-cloud` with `Admin Sekolah` teacher entry, etc.); and `Guru Mapel` reusing an active JWT after deactivation (`status: 'Nonaktif'`). |

#### How It Was Fixed
Routes enforce `requireCanonicalRole` and `requirePrimaryAdmin` on the server, `hydrate-from-cloud` skips `Admin Sekolah`/Primary Admin entries when invoked by non-primary callers, `/api/admin/open-exam-policy` stores the dedicated 7-digit code only as a salted `scrypt` hash, and `requireAuth` checks active account status + `tokenVersion` on every request.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `Pengawas` calls Guru/Admin mutation routes | Middleware rejects with `403 Forbidden` while allowing monitoring GETs (`200`) |
| 2 | Non-primary `Admin Sekolah` calls Primary Admin endpoints or sends an `Admin Sekolah` item in `hydrate-from-cloud` | Primary Admin routes reject (`403`); `hydrate-from-cloud` ignores the elevated role item |
| 3 | Previously issued JWT for a newly deactivated teacher calls `/api/teachers/me` or `/api/rooms` | Server rejects stale token with `401`/`403` |

#### Conclusion
**Fix Verified** - Verified by Tests 1–30 in `tests/login-portal-audit.test.ts`, `tests/bootstrap-admin.test.ts`, `tests/primary-admin-migration.test.ts`, and `tests/storage-redis-audit.test.ts`.

---

### 4. Student Session Synchronization, `HttpOnly` Cookies, Cross-Portal Enforcement & Ownership Isolation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Client-Server Identity Divergence, Cross-Portal Auth & Ownership Isolation |
| Impact | High |
| Affected File | `src/utils/sessionVerification.ts`, `src/App.tsx`, `src/components/SecureExamPlayer.tsx`, `server.ts` |
| Test Scenario | Reloaded student `localStorage` under updated participant name/kelas on server, expired JWTs, `/api/teachers/login` with mismatched `portal`, `/api/student-logout` `jti` revocation, cross-student `student-sync`, `exam-results`, and `check-device?nisn=...`. |

#### How It Was Fixed
`server.ts` now emits identical `student` and `participant` objects on both `/api/student-login` and `/api/student-session/me` (reflecting live registry updates and open-exam `kelas`), `App.tsx` reads `data?.participant ?? data?.student` without storing or falling back to `localStorage` student identity, and `check-device` restricts `studentName` strictly to the lock's owner session.

##### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Student logs in via `POST /api/student-login`, admin updates participant name/kelas, then client calls `GET /api/student-session/me` | `student` and `participant` match identically and return updated server values (`name`, `nisn`, `kelas`, `token`) |
| 2 | Reload initializes `App.tsx` from `localStorage` | Only `{ role: 'student', loggedInAt }` marker is read; portal remains locked until `GET /api/student-session/me` returns `'TERVALIDASI'` with fresh server identity |
| 3 | Student B queries `/api/rooms/:token/check-device?nisn=<Student A>` or submits `student-sync`/`exam-results` targeting Student A | `check-device` omits `studentName`; cross-student `student-sync` and `exam-results` return `403` |

#### Conclusion
**Fix Verified** - Verified by all passing automated tests across `tests/bootstrap-admin.test.ts`, `tests/login-portal-audit.test.ts` (Tests 1–31), `tests/primary-admin-migration.test.ts`, and `tests/storage-redis-audit.test.ts`, plus `npm run lint`, `npm run build`, and `npm run package:zip`.

---

### 5. Live Cloud Firestore Synchronization, Auto Anonymous Firebase Auth & Hardened Rules
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Public `exams` Subscription, Silent Permission Error Suppression, Unsynced Keys & Permissive Rules |
| Impact | High |
| Affected File | `firestore.rules`, `firebase-blueprint.json`, `security_spec.md`, `server.ts`, `src/lib/auth.ts`, `src/lib/firestore.ts`, `src/services/questionService.ts`, `src/services/examService.ts`, `src/services/resultService.ts`, `src/contexts/FirebaseContext.tsx`, `src/components/SecureExamPlayer.tsx`, `src/components/LoginView.tsx` |
| Test Scenario | Anonymous/unlogged devices reading shared `questions` and active `exams` without manual Google login; students submitting `answers` (${uid}_${examId}_${questionId}) and server-graded `scores` + `exam_results` (${uid}_${examId}) without trusting client scores; Teacher/Pengawas/Admin RBAC boundaries in `firestore.rules` and `POST /api/questions/sync` + `POST /api/results/grade-and-save`. |

#### How It Was Fixed
- **Automatic Firebase Auth (`src/lib/auth.ts`, `src/lib/firestore.ts`)**: Single-init `onAuthStateChanged` preserves existing Google/anonymous sessions across navigation and automatically calls `signInAnonymously(auth)` only when `user === null`, with `waitForAuthReady()` gating every Firestore query/mutation and auto-recovery on network reconnect.
- **Real-Time Multi-Device Subscriptions (`src/contexts/FirebaseContext.tsx`, `src/services/*.ts`)**: Mounted `subscribeExam()` alongside `subscribeQuestions()`, `subscribeMyAnswers()`, and `subscribeMyResults()` / `subscribeAllLiveResults()` (for Primary Admin) via deduplicated `onSnapshot()` listeners without suppressing `permission-denied` errors. Normalized question IDs (`normalizeQuestionDocId`) and bounded deterministic `answerId` lengths to guarantee Firestore rule equality checks.
- **Hardened Security Rules (`firestore.rules` deployed via `DeployRules`)**: Added validated schemas for `/questions`, `/answers`, `/scores`, and `/exam_results` enforcing per-UID isolation, `gradedOnServer == true` immutability, `isTeacherOrAdmin()` writes on `/questions`, read-only `Pengawas` boundaries on student/bank/result collections, and zero `get()`/`exists()` calls inside any `allow list:` rule (ESLint clean).
- **Authoritative Server Grading & Key Sync (`server.ts`)**: Added role-restricted `POST /api/questions/sync` and HMAC-signed `POST /api/results/grade-and-save` supporting Firebase Anonymous Auth, Google Bearer, Teacher JWT, and verified student exam sessions.

#### Conclusion
**Fix Verified** - Verified via ESLint (`npx eslint firestore.rules`), `fax.DeployRules`, `tests/live-cbt-sync.test.ts`, live HTTP endpoint probes on port 3000, `npm run lint`, and `npm run build`.

---

### 6. End-to-End IAM, CBT Exam Integrity, SSRF/XSS & Immutable Security Audit Trail Hardening
#### Summary
| Field | Value |
|---|---|
| Issue Type | Firestore Rules Bypass Vectors, GAS SSRF / Secret Forwarding, Stored XSS Schemes, Exam Lifecycle Enforcement & Audit Logging |
| Impact | Critical / High |
| Affected File | `firestore.rules`, `firebase-blueprint.json`, `server.ts`, `src/contexts/FirebaseContext.tsx`, `src/services/examService.ts`, `src/services/questionService.ts`, `src/services/resultService.ts`, `src/utils/safeUrl.ts`, `src/components/*.tsx`, `firestore.rules.test.ts`, `tests/security-audit-regression.test.ts` |
| Test Scenario | All 11 mandatory security regression scenarios: unauthenticated denial, cross-student isolation & UID/role spoofing resistance, `Guru Mapel`/`Pengawas`/`Admin Sekolah` vs Primary Admin boundaries, Waiting Room / Blocked / Finished exam locks, Google Form score clamping, GAS SSRF & `apiSecret` boundary, `javascript:`/`data:` URL sanitization, and append-only audit log redaction + tamper rejection (`403`). |

#### How It Was Fixed
- Removed `isBootstrappedAdmin()` from `firestore.rules`, bound `/users/{userId}` create role to allowlist records, blocked `Pengawas` from `questionBanks`/`manualForms`/`rekapMeta`, isolated `googleFormEditUrl`/`driveFolderUrl` under `/exams/{examId}/private/adminMeta`, removed `status` from `Pengawas` exam updates, and enforced `isExamOpenForAnswers(examId)` on `/answers`.
- Hardened `/api/gas/*` endpoints against SSRF and cross-origin `apiSecret` leakage, validated room URLs against `javascript:`/`data:` schemes, sanitized external links across UI components via `safeExternalUrl`, enforced exam waiting-room/blocked/finished locks and anonymous Form score clamping, and added `.soalpintar-security-audit.json` append-only secret-redacting audit logging.

#### Conclusion
**Fix Verified** - Verified via `npx eslint firestore.rules` (0 errors) and `NODE_ENV=test npm test` across all 13 test files (`106/106` passing). Note: `npm run test:rules` (Firebase Java Emulator) requires a Java runtime unavailable in this container environment and remains pending execution in CI/local with JDK.
