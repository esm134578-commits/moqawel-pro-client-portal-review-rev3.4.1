# أدلة التدقيق — إغلاق ما قبل الموافقة الثانية
## MOQAWEL PRO M1.5 — 2026-12-01 ~22:05 EET

جميع القيم أدناه قُرئت حيًا عبر GitHub API أو من الكود الفعلي في 2026-12-01 21:57–22:05 EET. لا أسرار في هذا الملف.

## 1. رؤوس الفروع

| الفرع / المستودع | HEAD (كامل) | الحكم |
|---|---|---|
| `test` — `esm134578-commits/moqawel-pro-preview` | `f231e1cd6d2e7e4d62598d7b05b995fdc16cc331` | = التزام إصلاح R1-NEW نفسه |
| `main` — `esm134578-commits/moqawel-pro-preview` | `d9671a9b8371a7e9c022564b5e33331545a0eac9` | بلا مساس |
| `main` — `esm134578-commits/moqawel-pro-client-portal-review-rev3.4.1` | `11265c71981c0aa3d14bb4fd883ebf92b80f295f` | بلا مساس (حزمة الأدلة) |

المقارنة `d9671a9b...f231e1cd6`: أمام بـ 10، خلف بـ 0 — سلسلة خطية واحدة، بلا دمج وبلا انحراف.

## 2. سلسلة الالتزامات العشرة (الأقدم ← الأحدث)

| # | الالتزام | الأب | التاريخ (UTC) | الرسالة (السطر الأول) | الملفات المتغيرة |
|---|---|---|---|---|---|
| 1 | `7f6df8ce0591` | `d9671a9b8371` | 2026-12-01 09:25:06 | Web signup: add invite code field (M1.5 task 1) | `apps/web/src/main.tsx` |
| 2 | `c415e3ce3d9d` | `7f6df8ce0591` | 2026-12-01 09:32:02 | Backup guard: refuse any DATABASE_URL that is not the approved preview DB (M1.5 task 2) | `apps/api/tests/backup.test.ts`، `scripts/backup.mjs` |
| 3 | `d06ae3d565eb` | `c415e3ce3d9d` | 2026-12-01 17:05:03 | M1.5 v3: backup/restore excludes session keys, rotates on restore (test branch) | `apps/api/tests/backup.test.ts`، `scripts/backup.mjs` |
| 4 | `c045253705bd` | `d06ae3d565eb` | 2026-12-01 17:05:53 | M1.5 v3: server integration with trusted session context (test branch) | 20 ملفًا (انظر أدناه) |
| 5 | `8f15500b14a3` | `c045253705bd` | 2026-12-01 17:29:51 | M1.5 v4: server review fixes (D1-D7), R-F4 kill test, session-lock perf tests (test branch) | `apps/api/src/server.ts`، `apps/api/tests/backup.test.ts`، `apps/api/tests/server-integration.test.ts`، `scripts/hosted-check-lib.mjs`، `scripts/migrate.mjs` |
| 6 | `5763acb7272c` | `8f15500b14a3` | 2026-12-01 17:34:30 | M1.5 v4: E2E migration to the session pattern, D4 fix, web Idempotency-Key (test branch) | `apps/web/src/api.ts`، `apps/web/src/main.tsx`، `e2e/mobile-audit.mjs`، `e2e/roles.e2e.mjs`، `e2e/stock-files.e2e.mjs`، `e2e/ui.e2e.mjs`؛ مضاف `e2e/m15-setup.mjs` |
| 7 | `1228c06989ca` | `5763acb7272c` | 2026-12-01 18:17:53 | M1.5 v4.1: last-owner serialisation (M5), deadlock retry, lock-tamper unhealthy release (test branch) | `apps/api/src/server.ts`، `apps/api/tests/server-integration.test.ts` |
| 8 | `9ef4058d5233` | `1228c06989ca` | 2026-12-01 18:53:52 | M1.5 v4.2 (Worker 2): cert:pay separation of duties (M1 §4.4.3, test branch) | `apps/api/src/contracts.ts`، `apps/api/tests/contracts.test.ts`، `docs/API.md` |
| 9 | `2a92f6d35521` | `9ef4058d5233` | 2026-12-01 19:32:42 | M1.5: register proposed migration 0010_m15_core.sql (v4.2, test branch only) | مضاف `db/migrations/0010_m15_core.sql` |
| 10 | `f231e1cd6d2e` | `2a92f6d35521` | 2026-12-01 19:45:14 | M1.5: R1-NEW pool cleanup - discard backends holding a session-level advisory lock 727273 (test branch only) | `apps/api/src/server.ts`؛ مضاف `apps/api/tests/r1new-pool-cleanup.test.ts` |

ملفات الالتزام `c045253705bd` العشرون: `apps/api/src/accounting.ts`، `apps/api/src/kit.ts`، `apps/api/src/server.ts`، `apps/api/src/setupcheck.ts`، `apps/api/tests/accounting.test.ts`، `apps/api/tests/business-gaps.test.ts`، `apps/api/tests/contracts.test.ts`، `apps/api/tests/hosted.test.ts`، `apps/api/tests/isolation.test.ts`، `apps/api/tests/migration-interruption.test.ts`، `apps/api/tests/roles-lifecycle.test.ts`، `apps/api/tests/setupcheck.test.ts`، `apps/api/tests/signup-invites.test.ts`، `apps/api/tests/stock.test.ts`، `apps/api/tests/tenant-rules.test.ts`، `render.yaml`، `scripts/hosted-check-lib.mjs`، `scripts/hosted-check.mjs`، `scripts/migrate.mjs`؛ ومضاف `apps/api/tests/server-integration.test.ts`.

**لا تغييرات غير معتمدة:** اتحاد قوائم الملفات = 33 ملفًا فريدًا، مطابق لمقارنة النطاق الكامل (0 حذف). شجرة HEAD: 77 blob / 88 مدخلًا مقابل 73/84 على `main` — الفرق +4 ملفات مضافة فقط (0010، واختبار R1-NEW، واختبار تكامل الخادم، و`e2e/m15-setup.mjs`).

## 3. الترحيلات عند رأس `test` (الشجرة `5882746c7c90a394b6d3d890f14439128e0cf4f1`)

| الملف | بصمة الـ blob | الحجم (بايت) | الحكم |
|---|---|---|---|
| `0001_foundation.sql` | `274a86cc6350070c1a91af041d701e4babb3f4ef` | 1,603 | مطابق |
| `0002_sessions_projects.sql` | `9c5c9ef45b75b5a3f7aa5f8a5409018fd20e812d` | 1,853 | مطابق |
| `0003_files_chat.sql` | `dc85353aaed132ab8766fb530f5924852a8c97be` | 2,376 | مطابق |
| `0004_roles_edit_delete.sql` | `48d40dc25c6a28134e88af40ed252272a7e93274` | 4,437 | مطابق |
| `0005_contracts_boq_certificates.sql` | `c2de934ae3fd53c753e18b2e0cde5bc48197dea1` | 5,053 | مطابق |
| `0006_expenses_custody.sql` | `ef33495122660613172491af108d3d3813017c50` | 4,596 | مطابق |
| `0007_no_self_approval_owed.sql` | `7335229f74a96d4b2c05f4168c645158c9761d3c` | 826 | مطابق |
| `0008_stock.sql` | `e273ffd535154599a6e63b005edccaa8726ecd50` | 5,015 | مطابق |
| `0009_app_role_membership.sql` | `247c47f760ee0760777680784b32818654df943d` | 562 | مطابق |
| `0010_m15_core.sql` | `8b1db754b87a765bde8aff112153c81f4316b3c6` | 148,717 | مطابق |

**0010 — SHA-256:** `b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8` — متحقق منه بطريقتين: فك ترميز الـ blob من GitHub API (148,717 بايت)، والنسخة المحلية في حزمة v4.2 (مطابقة بايتًا ببايت). 2,523 جزءًا بعدّ `split('\n')`.

**تحفظ — فحص `raw.githubusercontent.com` لم يكتمل من هذه البيئة:** `curl` أعاد HTTP 404 لملف 0010 **ولملفات معروفة الصحة أيضًا** (`main/render.yaml` و`main/db/migrations/0001_foundation.sql` و`test/render.yaml`)، ومحاولة `browser.open` فشلت بالطريقة نفسها. هذا قيد شبكي في هذه البيئة، لا دليل على غياب الملف — فـ GitHub API الموثَّق يؤكد وجود الـ blob وبصمته. إن كانت مطابقة raw مهمة، تُعاد من شبكة أخرى.

## 4. توافق كود الخادم مع الترحيل (مقروء من الكود الفعلي عند HEAD)

نسخة العمل `~/workspace/moqawel-redesign/moqawel-pro/` — `server.ts` ببصمة `874bb2b8b808…` و`contracts.ts` ببصمة `e10033e5b376…` (مطابقتان لرأس `test`). ملاحظة: مجلد `db/migrations/` في نسخة العمل يحوي 0001–0009 فقط (0010 غائب محليًا)؛ وقُرئ 0010 من شجرة المستودع ومن نسخة v4.2.

### 4.1 `acquireCleanClient` + `guardedQuery` — `apps/api/src/server.ts`

- `acquireCleanClient()` — سطور 164–179. الفحص (سطر 170): `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND classid=727273)`. فشل الفحص = ملوث (fail-closed، سطور 171–174). إتلاف الـ backend بـ `release(err)` (سطر 176). إعادة محاولة محدودة `pool.options.max + 2` (سطر 165؛ افتراضيًا 12) ثم رمي `runTx: no clean pooled connection available (R1-NEW taint)` (سطر 178). الفحص قبل `BEGIN` — `runTx` يستدعيه (سطر 194) ثم `BEGIN` (سطر 199).
- `guardedQuery()` — سطور 188–192.
- `runTx()` — سطور 193–214: خروج واحد لكل استدعاء (سطر 194)؛ وإعادة محاولة الجمود 40P01 حتى 3 محاولات على نفس العميل؛ وفشل COMMIT/ROLLBACK يدمر العميل (سطور 203، 206–207، 213).
- القمع مؤكد: `tenant()` ← `runTx` (سطر 253)، و`serverTx()` ← `runTx` (سطر 264)، و`serverTxLocked()` ← `runTx` (سطر 280).

### 4.2 تدفقات الدخول/الخروج/التبديل/الإلغاء/تغيير كلمة المرور

| التدفق | المعالج | المسار | محمي؟ |
|---|---|---|---|
| الدخول | `POST /api/auth/login`، سطور 340–351 | `pool.query` مكشوف: `tooManyFails` (343)، وبحث المستخدم (344)، وإدراج `login_attempts` (346)، و`create_session` (349) | لا — بالتصميم؛ INSERT غير مشمول بمحفز الجلسات (0010:1218–1220). و`session()` (سطر 84) و`sessionValid()` (سطر 93) قراءتان مكشوفتان لا تستدعيان أي دالة حارس (تعليق سطور 185–187). |
| الخروج | `POST /api/auth/logout`، سطور 353–356 | `guardedQuery('select public.revoke_session_by_hash($1)')` (سطر 355) | نعم |
| تبديل الشركة | `POST /api/session/company`، سطور 382–394 | `guardedQuery('select public.set_session_company($1,$2)')` (سطر 391)؛ و42501 ← 403 | نعم |
| تغيير كلمة المرور | `POST /api/auth/change-password`، سطور 396–421 | `serverTx` (سطر 410) ← `runTx`؛ و`change_user_password` (413) + `revoke_other_sessions` (414) في معاملة واحدة | نعم |
| `/api/me` | سطور 358–380 | `serverTx` ← `runTx` (سطر 372 `list_my_companies()`) | نعم |

ضحايا ما قبل الإصلاح (موثقة في تعليق سطور 125–163): التبديل والخروج كانا يفشلان **مرة واحدة** ثم يتعافى الـ pool ذاتيًا؛ وتغيير كلمة المرور كان يفشل **مرارًا بـ 401** لأن `runTx` كان يحرر العميل سليمًا بعد ROLLBACK. الإصلاح يغطي الثلاثة: التبديل/الخروج عبر `guardedQuery` قبل الاستدعاء المحمي، وتغيير كلمة المرور عبر فحص `runTx` قبل `BEGIN`. لا مسار في `server.ts` يستدعي دالة تستشير الحارس خارج `runTx`/`guardedQuery`.

### 4.3 `cert:pay` — `apps/api/src/contracts.ts`

- فحص الصلاحية: `move('pay', 'cert:pay', 'approved', 'paid', ', paid_at=now(), paid_by=$3')` — سطر 135 (عبر `route()` في `kit.ts:9–21` ← `hasPerm` في `server.ts:98–101`).
- الدافع = المعتمد ← 403: سطر 121 — `'اللي اعتمد المستخلص مينفعش يدفعه بنفسه'`؛ والتعليق (سطور 118–120) يستشهد بـ M1 §4.4.3 وCHECK في 0010 §M.
- `paid_by`: التحديث يضبط `status='paid', paid_at=now(), paid_by=$3` مع `$3 = s.user_id` (سطران 130، 135).
- التدقيق: `aud(c, s, 'cert.' + name, …)` (سطر 131) — للدفع يكتب الإجراء `cert.pay`.
- قيدا CHECK في 0010 §M: `payment_certificates_paid_by_ne_approver` (سطور 2133–2135) و`payment_certificates_paid_needs_payer` (سطور 2138–2140)؛ وعمود `paid_by uuid REFERENCES users(id)` (سطر 2129)؛ والفحوص الذاتية (سطور 2436–2455).
- **`GET /api/certificates/:id` لا يعرض `paid_by` — مؤكد.** قائمة أعمدة `certTotals` (سطور 6–13) هي `id, status, seq, period_end, reject_reason, gross, retention, advance, vat, total` فقط.

### 4.4 مطابقة كائنات 0010 مع مراجع الخادم

| كائن 0010 | موضعه في 0010 | مرجع الخادم | الحكم |
|---|---|---|---|
| `verified_company_id()` / `verified_user_id()` | سطور 688، 704 | `server.ts:241`، `server.ts:293` | مطابق |
| `lock_active_membership()` | سطر 1061 | `server.ts:230`، `server.ts:286` | مطابق |
| `m15_locked_txn_active()` | سطر 1183 | لا استدعاء مباشر — تستدعيه محفزات قاعدة البيانات (سطور 1224، 1239) | داخلي لقاعدة البيانات — بالتصميم |
| `create_company()` | سطر 1453 | `server.ts:488` | مطابق |
| دوال الجلسات الثماني (`get_session_by_hash`، `create_session`، `revoke_session_by_hash`، `revoke_other_sessions`، `set_session_company`، `register_user`، `change_user_password`، `list_my_companies`) | سطور 739، 759، 796، 821، 884، 938، 956، 982 | `server.ts:84, 93, 349, 355, 391, 414, 335, 413, 372` | مطابقة كلها |
| `bootstrap_claims`، `company_creation_requests` | سطور 611، 631 | لا مرجع مباشر — تُدار داخل `create_company()` (0010:1409، 1513–1562) | داخلي لقاعدة البيانات — بالتصميم |
| `session_issuer_keys` | سطر 570 | `scripts/backup.mjs` فقط (الاستثناء/التدوير) | مطابق |
| `allowed_transitions` | سطر 1665 (10 صفوف مزروعة) | محفزات قاعدة البيانات (0010:1705، 1740–1744)؛ و`backup.mjs:4, 119` (فحص 10 صفوف بالضبط) | داخلي لقاعدة البيانات — بالتصميم |
| محفزات التدقيق | `audit_insert_check` (سطر 1589، والمحفز 1632)؛ ومحفزات `created_by` (سطور 1888–1927) | الخادم يدرج صفوف `audit_log` (`kit.ts:8`؛ و`server.ts:431, 460, 536, 572, 583, 610, 690`) ويعتمد على المحفزات | مطابق |
| `cert:pay`، و`paid_by` | §M سطور 2100–2140 | `contracts.ts:135`، `:121`، `:131` | مطابق |
| `compute_session_proof()` / `verified_session()` | سطور 651، 673 | لا مرجع — مساعدان داخليان داخل `get_session_by_hash()` | داخلي لقاعدة البيانات — بالتصميم |

**لا مرجع خادم لكائن ترحيل مفقود أو متعارض.** التواقيع مطابقة لكتلة `GRANT EXECUTE … TO mq_server` (0010:2015–2037) وفحوص §L (0010:2258–2268).

### 4.5 استثناء مفاتيح الجلسات من النسخ — `scripts/backup.mjs`

- ثابت الاستثناء: سطر 5 — `EXCLUDED_FROM_BACKUP = ['session_issuer_keys']`.
- يُطبَّق في مسار ترتيب الجداول (سطر 13) — فلا ملف `.ndjson` ولا مدخل manifest ولا بصمة لجدول المفاتيح؛ ويسجل الـ manifest `excluded_tables` (سطر 43).
- الاستعادة ترفض النسخ القديمة الحاوية لمادة المفاتيح **قبل أي اتصال بقاعدة البيانات** (سطران 57–58).
- التدوير بعد الاستعادة (سطور 104–119): حذف المفاتيح، ومفتاح جديد واحد عبر `gen_random_bytes(32)` داخل قاعدة البيانات (سطر 115)، وإبطال كل الجلسات (116)، والتأكيد على مفتاح نشط واحد و0 جلسة حية و10 صفوف `allowed_transitions` (117–119).
- الحارس في أول `backup()` (سطر 37) وأول `restore()` (سطر 53) وعند نقطة الدخول (سطر 128).
- تغطية R-F4: اختبار القتل أثناء الاستعادة في `apps/api/tests/backup.test.ts` سطور 404+؛ واختبار الاستثناء B-F2 سطور 152–161؛ ورفض النسخ القديمة P-3 سطور 258–274. **لم يُعَد تشغيل R-F4 في هذه الجولة** (يحتاج PostgreSQL محليًا حيًا + ابن استعادة يُقتل) — النتيجة محمولة من سجل v4.2 (‏21/21، وR-F4 في 1483.8ms) مع إعادة قراءة الكود أعلاه.

## 5. `AUTO_MIGRATE` و`render.yaml` عند رأس `test`

Blob ‏`bbac9ebab5916c68dc53e171552f751ac08bfe1f` — 949 بايت — 29 جزءًا بعدّ `split('\n')`. قسم المتغيرات حرفيًا:

```yaml
    envVars:
      - key: DATABASE_URL
        sync: false
      - key: MIGRATION_DATABASE_URL
        sync: false
      - key: SETUP_CHECK_KEY
        sync: false
      - key: PREVIEW_DB_HOST
        sync: false
      - key: PREVIEW_DB_NAME
        sync: false
      - key: AUTO_MIGRATE
        value: "0"  # never auto-migrate; migrations run only via /setup-check
      - key: NODE_ENV
        value: "production"  # activates the guard's production check (no loopback exemption)
      - key: NODE_VERSION
        value: "22"
```

- **`AUTO_MIGRATE` = `"0"`** — لا تشغيل تلقائي؛ والترحيلات عبر `/setup-check` فقط.
- **`MIGRATION_DATABASE_URL` موجود بـ `sync: false`** (أُضيف في `c0452537`) — قيمته في لوحة Render فقط وليست في Git.
- الخدمة في الملف: `moqawel-pro-preview-055` (المعاينة) — node، free، فرانكفورت، `autoDeployTrigger: off`، والبناء `npm ci --include=dev && npm run web:build`، والتشغيل `npm run api`، وفحص الصحة `/api/health`. ملاحظة: هذا المخطط لخدمة المعاينة؛ وخدمة الاختبار منشأة يدويًا من اللوحة وليست معرّفة في الملف.
- **حد الصدق:** هذه قيمة Git. القيمة **الحية** على لوحة خدمة الاختبار لم تُقرأ في هذه الجولة (البند B2 في مذكرة BYPASSRLS) — وإن اختلفت فالحية هي الحاكمة.

## 6. مسار تنفيذ الترحيل يستخدم `MIGRATION_DATABASE_URL` — من الكود

| الملف | السطر | ما يثبته |
|---|---|---|
| `scripts/migrate.mjs` | 22 | `migrate(process.env.MIGRATION_DATABASE_URL)` |
| `apps/api/src/server.ts` | 789 | التشغيل التلقائي مشروط بـ `AUTO_MIGRATE === '1' && !SETUP_CHECK_KEY` |
| `apps/api/src/server.ts` | 791 | `/setup-check` يُسجَّل مع `() => process.env.MIGRATION_DATABASE_URL` و`() => process.env.DATABASE_URL` |
| `apps/api/src/setupcheck.ts` | 1–4، 29 | «owner-only migration URL»؛ وغياب المتغير ← 500 صريح |
| `scripts/hosted-check-lib.mjs` | 44، 46، 56 | فحص الحارس على `migrationUrl`، ثم الاتصال به، ثم `migrate(migrationUrl, …)` |

## 7. تشغيلات الحارس الجديدة (محلية، قراءة فقط — 2026-12-01 ~21:57 EET)

- `node --test scripts/db-url-guard.test.mjs` — **104/104 PASS**، 0 فشل، 0 متخطَّى (356.8ms). السجل: `guard-suite-run.log`.
- الفحص الصريح من حزمة الأدلة — **7/7 PASS**: ‏E1 قبول رابط الاختبار المجمّع، وE2 قبول رابط الاختبار المباشر، وE3 رفض رابط المعاينة، وE4 رفض مضيف المعاينة + قاعدة الاختبار، وE5 رفض مضيف الاختبار + `neondb`، وE6 رفض رابط إنتاج مُختلَق، وE7 رفض عند غياب المتغيرات (fail-closed). السجل: `guard-explicit-check.log`.

## 8. فحص حياة خدمة الاختبار فقط (2026-12-01 19:57:51 UTC)

`GET https://moqawel-pro-test-055.onrender.com/api/health` — **HTTP 200**، الجسم `{"status":"ok","db":true}` (25 بايت)، في 0.774 ثانية. المعاينة لم تُتصل، و`/setup-check` لم يُستدعَ.

## 9. مستودع المراجعة العام

- `main` عند `11265c71981c0aa3d14bb4fd883ebf92b80f295f` (حزمة الأدلة، الأب `9852d922`).
- مجلد `m15-preapproval2-evidence-20261201/` يحوي **18 ملفًا بالضبط**؛ ومجلد `m15-core-review-v4.2/` يحوي 10 ملفات. إجمالي المستودع: 103 blob.

## 10. ما لم يُنفَّذ في هذه الجولة (محمول من سجلات سابقة أو معلق)

- E2E وتدقيق الموبايل: **NOT RUN** (محمول من v4.2 — لا متصفح يصل localhost).
- R-F4: **NOT RUN** (محمول من سجل v4.2 — انظر §4.5).
- فحص `raw.githubusercontent.com`: **NOT COMPLETED** من هذه البيئة (انظر §3).
- B1 (Neon Console) وB2 (لوحة Render): **NOT DONE** — يحتاجان وكيل متصفح قادرًا (انظر مذكرة BYPASSRLS).
- لم تُعَد تشغيل اختبارات القبول أو المجموعة الكاملة في هذه الجولة — المطلوب كان التحقق من الحالة الفعلية، لا إعادة تنفيذ ما اعتُمد.
