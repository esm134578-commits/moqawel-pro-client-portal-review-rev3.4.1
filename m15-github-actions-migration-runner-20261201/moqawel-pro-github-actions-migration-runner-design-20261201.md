# GitHub Actions — Independent Database Migration Runner
## وثيقة التصميم الهندسي — MOQAWEL PRO (M1.5)
### 2026-12-01

> **الحالة: تصميم فقط — غير معتمد للتنفيذ.** هذه الوثيقة نتيجة مراجعة وتصميم.
> لا تأذن بإنشاء Workflow أو Commit أو Branch، ولا بتغيير أي Secret أو متغير،
> ولا بتطبيق أي ترحيل، ولا بأي اتصال بقاعدة بيانات. أي تنفيذ يتطلب موافقة
> مستقلة صريحة من صاحب المشروع بعد مراجعة هذه الوثيقة.
>
> **لا أسرار في هذه الوثيقة إطلاقًا:** لا روابط اتصال ولا كلمات مرور ولا مفاتيح
> ولا أي جزء سرّي. أسماء المضيفات وقواعد البيانات الواردة هنا هي معرّفات عامة
> سبق توثيقها في تقارير المراجعة.

## أساس التحقق

| البند | القيمة المتحقق منها |
|---|---|
| المستودع | `esm134578-commits/moqawel-pro-preview` (خاص Private) |
| فرع المراجعة | `test` — الرأس `f231e1cd6d2e7e4d62598d7b05b995fdc16cc331` (متحقق عبر GitHub API 2026-12-01) |
| الفرع الأساسي | `main` — `d9671a9b8371a7e9c022564b5e33331545a0eac9` بلا مساس (متحقق) |
| ملف 0010 | `db/migrations/0010_m15_core.sql` — blob ‏`8b1db754…` — 148,717 بايت — 2523 سطرًا — SHA-256 ‏`b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8` (متحقق بطريقتين: `git hash-object` وSHA-256) |
| الترحيلات 0001–0009 | بلا مساس؛ بصمات الـ blob مطابقة للنسخة المحلية (انظر §1) |
| لا `.github/` | لا يوجد أي مجلد `.github/` في المستودع (متحقق عبر API: 404 على `contents/.github`) — لا Workflows قائمة إطلاقًا |
| Actions مفعّلة؟ | **لم يُتحقق منها** — طلب `GET /repos/.../actions/permissions` أعاد 403 (الرمز الحالي بلا النطاق المطلوب) |

المرجع الأول للقراءة هو المستودع الفعلي عبر GitHub API للقراءة فقط؛ والنسخة
المحلية `~/workspace/moqawel-redesign/moqawel-pro/` استُخدمت مرجعًا ثانويًا
للبحث النصي فقط، بعد مطابقة بصمات الـ blob لكل ملف مقروء مع شجرة `test`
(كل الملفات المقروءة طابقت ما عدا `db/migrations/0010_m15_core.sql` غير
الموجود في النسخة المحلية أصلًا — وقُرئ من حزمة المراجعة v4.2 بعد مطابقة
بصمته `8b1db754…` وSHA-256 ‏`b8c1a6a4…` مع المستودع).

---

## §0 — الملخص التنفيذي

**المشكلة التي يحلها التصميم:** آلية الترحيلات الحالية تعتمد على مسار
`/setup-check` داخل خادم التطبيق المنشور على Render، أو على Shell في Render
(غير متاح على الخطة المجانية)، أو على One-off Job (يتطلب مفتاح Render API
جديدًا وخطة مدفوعة على الأرجح). لا توجد اليوم وسيلة مدعومة لتطبيق ترحيل على
قاعدة الاختبار دون الاعتماد على Render أو ترقيته. والفجوة المحددة التي يجب أن
يغلقها التصميم: إثبات هوية اتصال الترحيل عبر قيمة `MIGRATION_DATABASE_URL`
المحفوظة نفسها — وهو ما تعذّر حتى الآن (Shell محظور؛ وOne-off Job يتطلب
إذنًا وتكلفة).

**التصميم المقترح باختصار:** Workflow واحد في GitHub Actions، تشغيل يدوي فقط
(`workflow_dispatch`)، يشغّل سكربت Runner جديدًا (`scripts/migrate-runner.mjs`)
داخل عدّاء GitHub مستضاف. الـ Runner يتصل مباشرةً بـ Neon عبر
`MIGRATION_DATABASE_URL` المأخوذ من أسرار GitHub (وليس من Render)، وينفّذ
بالترتيب: حارس هوية قاعدة البيانات، ثم فحص ما قبل التنفيذ بالاستعلام القرائي
الوحيد على اتصال الترحيل نفسه (يطبع الحقول الأربعة فقط)، ثم التحقق من SHA-256
لملف الترحيل مقابل بصمة معتمدة تُدخل يدويًا، ثم قفل استشاري على مستوى قاعدة
البيانات، ثم تطبيق الترحيلات عبر `scripts/migrate.mjs` الحالي (معاملة واحدة
لكل ملف)، ثم فحوص ما بعد التنفيذ للقراءة فقط، ثم بيان تشغيل موقّع بالبصمات
يُرفع Artifact. لا يلمس الـ Runner خادم Render إطلاقًا، ولا يعدّل أي كود في
الخادم، ولا يمنح أي دور تطبيقي صلاحيات جديدة.

**الخلاصة الحاسمة — قيد مخطط موثّق من وثائق GitHub الرسمية (مقروءة
2026-12-01):** الركيزة المفترضة في التكليف — «GitHub Environments مع
required reviewers وwaiting timer» — **غير متاحة لهذا المستودع الخاص على
خطط Free وPro وTeam**. النص الرسمي (docs.github.com — Managing environments
for deployment):

> "For access to environments, environment secrets, and deployment branches
> in private or internal repositories, you must use GitHub Pro, GitHub Team,
> or GitHub Enterprise. If you are on a GitHub Free, GitHub Pro, or GitHub
> Team plan, other deployment protection rules, such as a wait timer or
> required reviewers, are only available for public repositories."
>
> "Users with GitHub Free plans can only configure environments for public
> repositories."

وعليه: على خطة Free لا يمكن تكوين Environments أصلًا لهذا المستودع الخاص؛
وعلى Pro يمكن تكوين Environments وأسرارها لقاعدة الاختبار، لكن **required
reviewers وwait timer يبقيان محظورين للمستودعات الخاصة إلا على GitHub
Enterprise**. التصميم في هذه الوثيقة مبني على هذا القيد: بوابة الاعتماد هي
التشغيل اليدوي نفسه (`workflow_dispatch` — لا يعمل إلا بضغطة إنسان مصرّح له)
+ مدخلات موافقة صريحة تُتحقق منها آليًا (بصمة SHA-256 المعتمدة + SHA الالتزام
المعتمد + اسم البيئة) + سجل تشغيل غير قابل للتعديل بعد وقوعه. وقرار الترقية
إلى Pro أو Enterprise — إن أُريد الاعتماد الأصلي عبر Environments — يبقى
قرارًا مستقلًا لصاحب المشروع، وليس جزءًا من هذا التصميم. انظر §13 و§14.

**التوصية النهائية (مختصرة؛ التفصيل في §14):** التصميم **صالح للتنفيذ
لبيئة الاختبار فقط، بعد 6 تعديلات** مذكورة في §14 (أهمها: تثبيت خطة حساب
GitHub، واستبدال بوابة required reviewers ببوابة التشغيل اليدوي + المدخلات،
وتأجيل أي سلك للإنتاج حتى حسم الخطة). ولا يُنفَّذ أي جزء منه قبل موافقة
مستقلة.

---

## §1 — المراجعة الهندسية للقراءة فقط (فرع `test` عند `f231e1cd6`)

### 1.1 آلية الترحيلات الحالية وملفات SQL

**الملفات** (`db/migrations/` — 10 ملفات، كلها متحقق من بصماتها):

| الملف | الحجم (بايت) | blob | المحتوى باختصار |
|---|---|---|---|
| `0001_foundation.sql` | 1,603 | `274a86cc…` | `companies` والأساس |
| `0002_sessions_projects.sql` | 1,853 | `9c5c9ef4…` | الجلسات والمشروعات؛ إنشاء دور `mq_app` |
| `0003_files_chat.sql` | 2,376 | `dc85353a…` | الملفات والمحادثة |
| `0004_roles_edit_delete.sql` | 4,437 | `48d40dc2…` | كتالوج `permissions` والأدوار |
| `0005_contracts_boq_certificates.sql` | 5,053 | `c2de934a…` | العقود وجدول الكميات والمستخلصات |
| `0006_expenses_custody.sql` | 4,596 | `ef334951…` | المصروفات والعهدة |
| `0007_no_self_approval_owed.sql` | 826 | `7335229f…` | قيد `expenses_no_self_approval` ‏`NOT VALID` |
| `0008_stock.sql` | 5,015 | `f2b6acbd…` | المخازن وحركات المخزون |
| `0009_app_role_membership.sql` | 562 | `247c47f7…` | منح `GRANT mq_app TO <current_user> WITH SET TRUE` لمالك غير superuser (PostgreSQL 16+) |
| `0010_m15_core.sql` | 148,717 | `8b1db754…` | قلب M1.5 (الأقسام A–M، انظر 1.6) — مسجل في `test` عند `2a92f6d3`، ولم يُطبَّق على أي قاعدة |

**المشغّل** `scripts/migrate.mjs` (22 سطرًا، blob ‏`3ceadde3…`) — النقاط
الحاسمة:

- السطر 10: `CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz DEFAULT now())` — **في autocommit، قبل حلقة الترحيل**. فشل أول ترحيل يترك جدول `schema_migrations` فارغًا؛ وإعادة التشغيل آمنة لأن الحلقة تتخطى المطبَّق.
- السطر 11: قراءة كل الصفوف المطبَّقة إلى خريطة `done`.
- السطر 15: `if (done.has(f))` — إن اختلفت البصمة عن المخزنة يُرمى خطأ «`migration ${f} was modified after being applied`» ويتوقف كل شيء؛ وإن طابقت يُتخطى الملف.
- السطر 16: كل ملف في `BEGIN` → SQL الملف → `INSERT INTO schema_migrations` → `COMMIT`؛ وعند أي خطأ `ROLLBACK` ثم رمي خطأ «`migration ${f} failed`». **كل ملف في معاملة واحدة (قاعدة N-13)، لكن الملفات بعضها مع بعض ليست في معاملة واحدة.**
- السطر 22 (نقطة الدخول CLI): `migrate(process.env.MIGRATION_DATABASE_URL)` — لا وسيطات أخرى ولا فحص بصمة معتمدة.
- **لا يوجد أي قفل ترحيلات**: لا `pg_advisory_lock` ولا `pg_try_advisory_lock` في `migrate.mjs` إطلاقًا (متحقق بـ grep). تشغيلان متزامنان لنفس الملفين سيتسابقان على `INSERT` في `schema_migrations`؛ والثاني يفشل غالبًا بـ `23505` — أي أن المنع الحالي صدفة وليس تصميمًا، ورسالة الفشل غير واضحة.
- **لا يوجد تحقق من بصمة معتمدة خارجية**: المقارنة الوحيدة هي بين الملف الحالي وصف `schema_migrations` المخزن. ملف لم يُطبَّق بعد يُقبل كما هو دون أي ربط بوثيقة اعتماد.
- الملفات تُقرأ من `db/migrations` مرتبة بالاسم؛ وأي ملف `.sql` جديد في المجلد سيُطبَّق تلقائيًا في التشغيلة التالية — لا قائمة بيضاء بأسماء الملفات المتوقعة.
- `scripts/hosted-check-lib.mjs` (السطور 20–33، `buildMigrationDir()`): يبني مجلد ترحيلات مؤقتًا بنسخ 0001–0009 من المستودع + ملف 0010 من `MQ_M15_MIGRATION`، ويفشل مغلقًا إن غاب الملف أو اختلفت بصمته عن `MQ_M15_MIGRATION_SHA256` (إن ضُبط). هذا هو المكان الوحيد الذي يوجد فيه فحص SHA-256 خارجي — وهو في مسار `/setup-check` لا في `migrate.mjs` نفسه.

**ملاحظة توثيقية (ليست حاجبة):** ترويسة `0010_m15_core.sql` السطر 2 ما زالت
تقول «VERSION 4.1» بينما سجل التغييرات داخل الملف نفسه (السطور 267 و356)
يوثّق v4.2 (إصلاح R1 الجذري و`cert:pay`). البصمة هي المرجع لا الترويسة،
لكن الترويسة تستحق تصحيحًا عند أي مراجعة لاحقة للملف — ولا يُعدَّل الملف
الآن (مسجل بموافقة #1).

### 1.2 مسار `/setup-check`

- `apps/api/src/setupcheck.ts` (37 سطرًا، blob ‏`c7a96da9…`): صفحة `GET /setup-check` + `POST /api/setup-check`.
  - السطر 22: `registerSetupCheck` لا يفعّل شيئًا إن غاب `SETUP_CHECK_KEY` أو كان أقصر من 16 حرفًا.
  - السطور 24–26: حدّ فشل: 5 إخفاقات في 10 دقائق ← `429`؛ والمفتاح يُقارن بـ `timingSafeEqual` على SHA-256؛ وتأخير 800ms عند الفشل.
  - السطر 27: `running` — علامة في الذاكرة تمنع تشغيلين متزامنين **في نفس عملية الخادم فقط** (409 إن كان فحص شغالًا). ليست قفلًا على مستوى قاعدة البيانات ولا عبر نسخ الخادم.
  - السطر 29: غياب `MIGRATION_DATABASE_URL` ← `500` («`MIGRATION_DATABASE_URL` مش متحط في Render»). وهذا هو القفل الحالي لمسار التطبيق: المتغير غير موجود على خدمة الاختبار حتى ضُبط في 2026-12-01 ~22:37 EET.
  - السطر 31: تنفيذ الفحص عبر `runHostedCheck(migrationUrl, appUrl, [])` من `scripts/hosted-check-lib.mjs`؛ والسطر 32: تفاصيل الخطوات تُنقّى من السلسلتين باستبدالهما بـ `***` قبل الإرجاع.
- `scripts/hosted-check.mjs` (6 أسطر): نقطة دخول CLI — يقرأ المتغيرين من البيئة ويرفض بغياب أي منهما (exit 2)، ويطبع `HOSTED CHECK OK`/`FAILED`.
- `scripts/hosted-check-lib.mjs` (184 سطرًا، blob ‏`8e6d35ae…`): الفحص الكامل —
  حارس URL على المتغيرين (السطور 44–45)؛ اتصال بالمالك؛ فحص الإصدار و`rolsuper`/`rolcreaterole`؛ رفض قاعدة غير فارغة بلا `--allow-nonempty`؛ فحص `pgcrypto`؛ **تطبيق الترحيلات عبر `migrate()`** (السطر 60)؛ فحص وجود أدوار `mq_app` و`mq_server` و`mq_ops` وسماتها (بلا BYPASSRLS وبلا superuser)؛ ضبط كلمة مرور `mq_server` من `DATABASE_URL`؛ ثم **مسبار عزل قائم على الجلسات** بصفوف وهمية ثابتة المعرّفات (يُدخل مستخدمين وشركتين وهميين كمالك، ويفحص رفض RLS لصف شركة أخرى، وعدم رؤية شيء بلا شركة، وعدم قراءة دور المستأجر لجدول `users`) ثم ينظّفها — بما فيه تعطيل RLS مؤقتًا على جدولي الأدوار أثناء التنظيف وإعادة تمكينه وفرضه في `finally` (مع فحص لاحق أنه عاد). الفحص **يكتب في قاعدة البيانات** (ترحيلات + صفوف وهمية + كلمة مرور دور) — فهو ليس فحص قراءة فقط، وهذا مقبول في سياقه (قاعدة اختبار فارغة مهيأة لهذا الغرض) لكنه سبب إضافي لعدم صلاحيته كأداة تحقق روتينية بعد التطبيق.
- **نقاط ضعف مسار `/setup-check` كآلية ترحيلات (موثقة من الكود نفسه):**
  1. يعمل داخل خادم التطبيق المنشور — أي أن الترحيل يمر عبر خدمة Render أصلًا (وهو الاعتماد الذي يريد التصميم الجديد إزالته).
  2. يعمل بمفتاح مشترك واحد (`SETUP_CHECK_KEY`) بلا هوية مشغّل ولا سجل تدقيق موثوق (السجل الوحيد هو سطر `console.log('setup-check:', ...)` في سجلات Render).
  3. علامة `running` في الذاكرة لا تمنع تشغيلين من نسختين مختلفتين من الخادم ولا من استدعاءين متزامنين عبر `migrate.mjs` المباشر.
  4. فشل `/setup-check` بعد بدء `migrate()` غير قابل للاستئناف عبر HTTP: `schema_migrations` تُنشأ في autocommit قبل الحلقة، والملفات المطبَّقة جزئيًا تبقى مطبَّقة؛ وإعادة الاستدعاء تتخطاها (صحيح وظيفيًا، لكن بلا تقرير صريح بما طُبّق في المحاولة الأولى).
  5. لا يتحقق من SHA-256 معتمد لملف 0010 إلا إن ضُبط `MQ_M15_MIGRATION_SHA256` في بيئة الخادم — وهو غير مضبوط على Render (المتغيرات الثمانية لا تشمله).

### 1.3 استخدام `MIGRATION_DATABASE_URL` و`DATABASE_URL`

| المتغير | أين يُستخدم | الدور المقصود |
|---|---|---|
| `MIGRATION_DATABASE_URL` | `server.ts:789` (ترحيل إقلاع مشروط)؛ `server.ts:791` (يُمرَّر كـ getter إلى `registerSetupCheck`)؛ `setupcheck.ts:29`؛ `migrate.mjs:22` (نقطة دخول CLI)؛ `hosted-check.mjs:3`؛ `backup.mjs` **لا** يستخدمه | رابط المالك `neondb_owner` — الترحيلات + فحوص المالك + النسخ/الاستعادة عبر `DATABASE_URL`؟ انظر الملاحظة أدناه |
| `DATABASE_URL` | `server.ts:787–790` (شرط وجود + حارس + Pool)؛ `server.ts:791` (getter إلى `registerSetupCheck`)؛ `setupcheck.ts:30`؛ `hosted-check.mjs:4`؛ `backup.mjs:128–129` (نقطة دخول CLI)؛ `dev-db.mjs` | رابط دور التطبيق `mq_server` — كل حركة الخادم؛ والنسخ/الاستعادة تعملان به **بعد** أن يتحقق الحارس من هويته، ويشترط `assertOwnerRole` أن لا يكون `mq_app`/`mq_server`/`mq_ops` (أي أنه في سياق النسخ يُتوقع رابط مالك أيضًا — ازدواج دلالي موثق في `backup.mjs:9–12`) |

**الازدواج الموثق:** اسم `DATABASE_URL` يدل على رابطين مختلفين حسب السياق:
في الخادم هو رابط `mq_server`، وفي `backup.mjs` يجب أن يكون رابط مالك
(`assertOwnerRole` يرفض أدوار التطبيق الثلاثة). التصميم الجديد يجب أن يزيل
هذا الالتباس في الـ Runner: متغير واحد باسم صريح
(`MIGRATION_DATABASE_URL`) ولا شيء غيره، ولا يقرأ `DATABASE_URL` إطلاقًا.
`render.yaml` (28 سطرًا، blob ‏`bbac9eba…`): يعلن `DATABASE_URL` و
`MIGRATION_DATABASE_URL` و`SETUP_CHECK_KEY` و`PREVIEW_DB_HOST` و
`PREVIEW_DB_NAME` كلها `sync: false` (تُدخل في اللوحة)، و`AUTO_MIGRATE "0"` و
`NODE_ENV "production"` و`NODE_VERSION "22"`. ملاحظة: `render.yaml` يخص
خدمة **المعاينة** `moqawel-pro-preview-055` فقط؛ وخدمة الاختبار أُنشئت يدويًا
من اللوحة لا من الـ Blueprint، فإعلان `MIGRATION_DATABASE_URL` في
`render.yaml` لم ينشئ المتغير على خدمة الاختبار (وهو سبب غيابه حتى
2026-12-01). الـ Runner الجديد لا يعتمد على `render.yaml` إطلاقًا.

### 1.4 إعداد `AUTO_MIGRATE=0`

- القراءة الوحيدة: `apps/api/src/server.ts:789`:
  `if (process.env.AUTO_MIGRATE === '1' && !process.env.SETUP_CHECK_KEY) { ... migrate(process.env.MIGRATION_DATABASE_URL) }`.
  أي أن الترحيل عند الإقلاع يتطلب **شرطين معًا**: القيمة حرفيًا `"1"` **وغياب**
  `SETUP_CHECK_KEY`. بوجود المفتاح (وهو مضبوط على خدمتي المعاينة والاختبار)
  لا يعمل الترحيل التلقائي إطلاقًا مهما كانت قيمة `AUTO_MIGRATE`.
- القيمة `"0"` مضبوطة في `render.yaml:23` وفي لوحة خدمة الاختبار (متحقق حيًا
  2026-12-01 ~22:02 EET). فالوضع الحالي: لا ترحيل تلقائي على الإطلاق.
- **أثر على التصميم:** الـ Runner لا يحتاج إلى لمس `AUTO_MIGRATE` ولا إلى
  تغييره؛ ويجب أن يتحقق في فحص ما قبل التنفيذ من أن الخادم لن يعيد تطبيق
  الترحيلات من تلقاء نفسه — وهو مضمون بالشرطين أعلاه. وأي تصميم مستقبلي
  يعيد تفعيل `AUTO_MIGRATE=1` سيعيد إدخال مسار ترحيل غير مدقَّق ويجب أن
  يُمنع صراحةً في وثيقة التشغيل.

### 1.5 إنشاء اتصالات PostgreSQL وإدارة الـ Pool

`apps/api/src/server.ts` (793 سطرًا، blob ‏`874bb2b8…`) — النقاط المرتبطة
بالتصميم:

- السطر 790: `const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX ?? 5) })` — Pool واحد برابط التطبيق فقط. لا Pool ثانٍ لاتصال الترحيل داخل الخادم.
- السطر 40: `pool.on('error', ...)` — معالج إلزامي لأخطاء العملاء الخاملة (بدونه تموت العملية).
- السطور 81–97: `session()` — حل الجلسة من قاعدة البيانات عبر `get_session_by_hash` (بصمة SHA-256 للرمز)؛ والرمز الخام لا يغادر الخادم.
- السطر 99: `hasPerm()` — الصلاحيات بيانات في `role_permissions`، وتُفحص داخل المعاملة على العميل المقفل.
- السطر 164: `acquireCleanClient()` — فحص `pg_locks` لقفل استشاري بمستوى جلسة (class ‏727273) قبل كل `BEGIN`، وإتلاف الاتصال الملوث بـ `release(err)`، وإعادة محاولة بحد `pool max + 2`. (إصلاح R1-NEW من حزمة الأدلة.)
- السطر 188: `guardedQuery()` — للاستدعاءين العاريين (التبديل والخروج) اللذين لا يمران بـ `runTx`.
- السطر 193: `runTx()` — قمع المعاملات: `BEGIN` → `open()` → `work()` → `COMMIT`؛ وإعادة محاولة الجمود (40P01) حتى 3 مرات؛ وفشل `COMMIT` ← `{ denied: 'commit_unknown' }` ← 409، **بلا إعادة محاولة** (النتيجة غير معروفة)؛ وإتلاف العميل عند فشل `COMMIT`/`ROLLBACK`؛ وكل السياق `SET LOCAL` فقط (بلا `SET` وبلا `DISCARD ALL`).
- السطر 225: `lockStep()` — `set_config('app.session_token_hash', ...)` ثم `SET LOCAL lock_timeout='5s'` ثم `lock_active_membership()` كأول عبارة تمس البيانات (قفل صف الجلسة `FOR SHARE` ثم صف العضوية) ثم `SET LOCAL ROLE mq_app` ثم إعادة التحقق من الهوية.
- السطر 251: `tenant()` — معاملة مستأجر كاملة؛ والسطر 263: `serverTx()` (بلا قفل)؛ والسطر 278: `serverTxLocked()` (بقفل + قفل استشاري اختياري 727272).
- **ما يعنيه هذا للـ Runner:** لا شيء من هذه الآلية يُستخدم في الترحيلات —
  `migrate.mjs` يستخدم `pg.Client` واحدًا (لا Pool) ويعمل كمالك مباشرةً بلا
  سياق جلسة وبلا `SET ROLE`. فالـ Runner لا يحتاج إلى Pool ولا إلى سياق
  الجلسة؛ ويجب أن يبقي اتصال الترحيل منفصلًا تمامًا عن Pool التطبيق
  (اتصال `Client` واحد قصير العمر، يُغلق في `finally` — كما في
  `migrate.mjs:7–21`).

### 1.6 آليات RLS وFORCE RLS وسياق الجلسات

**من 0001–0009 (مراجعة نصية):** 5 ظهورات حرفية لـ `FORCE ROW LEVEL SECURITY`
و5 لـ `ENABLE ROW LEVEL SECURITY` و5 لـ `CREATE POLICY` — والعدد الظاهري
منخفض لأن 0005/0006/0008 تولّد الأوامر بحلقات `EXECUTE format(...)` على
قوائم الجداول (مثلًا `ALTER TABLE %I FORCE ROW LEVEL SECURITY`). الرقم
الموثق حيًا من فحص قاعدة الاختبار (2026-12-01): **13 جدول مستأجر بـ FORCE
RLS + سياسة `<table>_tenant` تقرأ `app.company_id`**، و4 جداول بلا RLS
(`memberships` و`audit_log` و`company_roles` و`role_permissions`) — وهذا ما
يعالجه 0010. وفي `docs/DATABASE.md:3`: «Every company-owned table has
`company_id` and forced row-level security (RLS)».

**من 0010 (الأقسام A–M، الأسطر بين قوسين):**

- ‏A (452): الأدوار `mq_server` و`mq_ops`، وتشديد `mq_app` (بلا أي منح على الجداول الأربعة و`companies` و`users` و`sessions` و`login_attempts` و`permissions`؛ وبلا ALTER/DROP/TRUNCATE/تعطيل محفزات؛ وDELETE فقط على `boq_items` و`certificate_lines`).
- ‏B (566): فصل قراءة الجلسات وإثبات HMAC — جدول `session_issuer_keys` + عمودا `proof` و`key_version`؛ والترحيل يُبطل كل الجلسات القائمة بلا backfill.
- ‏C (604): جدولا `bootstrap_claims` و`company_creation_requests` (بلا سياسات وبلا منح).
- ‏D (646): دالتا `verified_company_id()` و`verified_user_id()` (‏SECURITY DEFINER، مالكهما المالك، `search_path` ثابت؛ وEXECUTE مسحوبة من PUBLIC وممنوحة لـ `mq_app` و`mq_server` فقط).
- ‏E (1243): استبدال سياسات الجداول الـ13 بـ `company_id = public.verified_company_id()`.
- ‏F (1363): إغلاق Bootstrap — دالة `create_company()` (‏DEFINER، EXECUTE لـ `mq_server` وحده، بلا INSERT لـ `mq_server` على `companies`) + محفز `companies_seed_roles()`.
- ‏G (1573): محفز `audit_insert_check` — التصنيف الثلاثي (عمليات مستخدم / أحداث نظام / عمليات تشغيلية)؛ وقائمة أحداث النظام المسماة في السطر 1353: `system.migrate` و`system.backup` و`system.restore` و`system.setup` و`system.role_grant` و`system.restore_verification` — والقيد: حدث النظام يتطلب actor وcompany كلاهما NULL و`current_user IN ('neondb_owner','mq_ops')`.
- ‏H (1636): حماية المعتمد — جدول `allowed_transitions` + محفزات منع التعديل على المعتمد.
- ‏I (1931): التحقق من قيد `expenses_no_self_approval` (‏G-DB4).
- ‏J (1949): قيود `>= 0` على مجاميع المستخلصات (D-26).
- ‏K (1965): المنح.
- ‏M (2100): فصل `cert:pay` — الصلاحية في الكتالوج + عمود `paid_by` + قيدا CHECK (`paid_by <> approved_by` و`status='paid'` ⇒ `paid_by NOT NULL`)؛ ويُقابلها في الخادم `contracts.ts:135` (`move('pay', 'cert:pay', 'approved', 'paid', ...)`).
- ‏L (2142): فحوص ذاتية داخل معاملة الترحيل — السمات الست لكل دور تطبيقي + مصفوفة العضويات + منح EXECUTE + **FORCE RLS على 13 جدولًا** (السطر 2388: العدد يجب أن يساوي 13) + RLS بلا FORCE على `memberships` و`audit_log` و`sessions` (السطور 2368 و2379 و2394)؛ وأي فشل يفشل الترحيل كاملًا ويرجع المعاملة. **استثناء صريح موثق:** سمات المالك لا تُفحص أبدًا («On Neon, neondb_owner legitimately has rolbypassrls=true and rolcreaterole=true»).
- القفل الاستشاري للمعاملة: `lock_active_membership()` تأخذ `pg_advisory_xact_lock(727273, ...)` (السطر 1158)؛ وقفل M5 ‏727272؛ وقفل الجلسة 727271. **لا يوجد قفل استشاري للترحيلات نفسها** — وهذه هي الفجوة التي يغلقها الـ Runner بمفتاح جديد (727270، انظر §7).

### 1.7 سجل الترحيلات ومنع التكرار والتزامن

- **السجل:** جدول `schema_migrations(name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz DEFAULT now())` — يُنشأ في `migrate.mjs:10` في autocommit؛ وكل ملف مطبَّق يُسجَّل ببصمته داخل معاملته (السطر 16). وإعادة التطبيق مستحيلة للملف نفسه ما دامت البصمة مطابقة؛ وتعديل ملف مطبَّق يُفشل التشغيلة كلها قبل أي تطبيق جديد.
- **منع التكرار على مستوى الخادم:** إنشاء الشركة فقط له Idempotency (`company_creation_requests` + `Idempotency-Key` إلزامي في `server.ts` — السطر ~`POST /api/companies`). **لا يوجد مفتاح Idempotency للترحيلات نفسها** — الضمان الوحيد هو صف `schema_migrations`.
- **منع التزامن: غير موجود.** لا قفل استشاري ولا قفل صف ولا `concurrency` في أي مكان في مسار الترحيل. الحماية الوحيدة هي علامة `running` في ذاكرة عملية خادم واحدة (`setupcheck.ts:27`)، وهي لا تعمل عبر نسختين ولا عبر استدعاء `migrate.mjs` المباشر. تشغيلان متزامنان لـ `migrate()` سيتسابقان؛ والثاني سيفشل غالبًا عند `INSERT` بـ `23505` بعد أن يكون الأول قد طبّق بعض الملفات — والنتيجة النهائية سليمة (الملفات المطبَّقة متخطاة في إعادة التشغيل) لكن بلا تقرير واضح وبلا ضمان ضد تداخل ملفين مختلفين في نفس اللحظة.
- **لا يوجد تحقق من البصمات ضد قائمة معتمدة** (انظر 1.1).
- **إعادة التشغيل بعد فشل:** آمنة وظيفيًا (الملفات المطبَّقة متخطاة، والملف الفاشل رُجع بالكامل لأنه في معاملة واحدة)، لكن بلا استئناف من منتصف الملف: ملف يفشل في منتصفه يُعاد من أوله. وملف 0010 نفسه (2523 سطرًا) يعمل في معاملة واحدة عبر `migrate.mjs` — فانقطاع الاتصال أثناءه يرجع كل شيء.

### 1.8 اختبارات M1.5 الحالية ونتائجها الموثقة

**الجرد** (`apps/api/tests/` — 15 ملفًا، 3655 سطرًا إجمالًا؛ والـ blob كلها
مطابقة لشجرة `test`):

| الملف | الأسطر | النطاق |
|---|---|---|
| `server-integration.test.ts` | 440 | HTTP عبر `app.inject`: دخول/خروج/تبديل/شركة/أعضاء/تزامن |
| `isolation.test.ts` | 435 | عزل شركتين وسياق الجلسة |
| `backup.test.ts` | 472 | النسخ/الاستعادة + R-F4 |
| `migration-interruption.test.ts` | 565 | انقطاع الترحيل (منها I-D2: فشل فحص pgcrypto بعد ترحيل ناجح؛ والاستعادة اليدوية تنجح) |
| `r1new-pool-cleanup.test.ts` | 249 | تنظيف R1-NEW (R1N-1..R1N-5) |
| `contracts.test.ts` | 192 | منها `cert:pay` (الدافع ≠ المعتمد، 409/403) |
| `roles-lifecycle.test.ts` | 184 | دورة حياة الأدوار |
| `tenant-rules.test.ts` | 197 | قواعد المستأجر |
| `stock.test.ts` | 193 | المخزون |
| `accounting.test.ts` | 245 | المحاسبة |
| `foundation.test.ts` | 42 | الأساس |
| `business-gaps.test.ts` | 161 | الفجوات التجارية |
| `hosted.test.ts` | 119 | فحص hosted-style بمالك غير superuser + عزل API |
| `setupcheck.test.ts` | 37 | صفحة الفحص: بلا مفتاح/مفتاح خاطئ/مفتاح صحيح/بلا تسرب أسرار/قاعدة غير فارغة/حد المعدل |
| `signup-invites.test.ts` | 124 | بوابة الدعوات |

**النتائج الموثقة (من حزم v4.2 والأدلة والإغلاق — لا من إعادة تشغيل هنا):**
المجموعة الكاملة 124/124؛ وملف القبول 91/91؛ والحارس 104/104؛ وR-F4 ناجح.
**تحذير ملزم:** هذه نتائج محلية على مثيلات embedded-postgres مؤقتة، وليست
دليل جاهزية إنتاج. ولم تُعَد تشغيلها في هذه المراجعة (مراجعة قراءة فقط).
`e2e/m15-setup.mjs` (4242 بايت): مساعد E2E يبني مجلد ترحيلات مؤقتًا من
0001–0009 + ملف 0010، ويفشل مغلقًا عند غياب 0010 أو اختلاف بصمته — لكن
مساره الافتراضي ما زال مسارًا مطلقًا `/home/hatch/...` (قيد موثق: يعمل في
هذه البيئة فقط ما لم يُضبط `MQ_M15_MIGRATION`).

### 1.9 التبعيات والملفات التي ستحتاج إلى تعديل عند اعتماد التصميم

| الملف | التأثر | السبب |
|---|---|---|
| `scripts/migrate.mjs` | **تعديل صغير** | إضافة قفل استشاري اختياري للترحيل (`opts.lockKey`) + قائمة بيضاء بأسماء الملفات المتوقعة + وضع `dry-run` للفحص دون تطبيق (انظر §7). لا تغيير في منطق المعاملات ولا في `schema_migrations`. |
| `scripts/db-url-guard.mjs` | **تعديل صغير** | تعميم الحارس: اليوم يقارن مع `PREVIEW_DB_HOST`/`PREVIEW_DB_NAME` فقط (وهما قيمتا المعاينة/الاختبار حسب البيئة). الـ Runner يحتاج حارسًا يقبل مضيفًا وقاعدة متوقعين كوسيطين (لبيئة الاختبار أولًا، وللإنتاج لاحقًا بلا خلط). |
| `.github/workflows/migrate.yml` | **جديد** | الـ Workflow نفسه (انظر §6). |
| `scripts/migrate-runner.mjs` | **جديد** | الـ Runner: الفحوص + الاستدعاء + البيان (انظر §7). |
| `scripts/migrate-preflight.mjs` | **جديد** (أو جزء من الـ Runner) | فحص ما قبل التنفيذ القرائي الوحيد + فحوص ما بعد التنفيذ (انظر §7). |
| `apps/api/tests/migrate-runner.test.ts` | **جديد** | اختبارات الـ Runner على مثيلات embedded-postgres (انظر §10). |
| `apps/api/src/server.ts` | **بلا تعديل في هذه المرحلة** | لا يمس الـ Runner الخادم. لاحقًا (بقرار مستقل): تعطيل تنفيذ الترحيل من `/setup-check` بعد اعتماد الـ Runner. |
| `apps/api/src/setupcheck.ts` | **بلا تعديل في هذه المرحلة** | يبقى كما هو حتى قرار مستقل بفصل الترحيل عنه. |
| `scripts/hosted-check-lib.mjs` | **بلا تعديل** | يبقى أداة فحص يدوية؛ والـ Runner لا يستدعيه (لأنه يكتب صفوفًا وهمية ويطبّق ترحيلات — خارج نطاق تشغيلة ترحيل واحدة). |
| `scripts/backup.mjs` | **بلا تعديل** | يُستخدم كما هو لنسخة ما قبل التطبيق (يدويًا قبل التشغيلة، انظر §3). |
| `render.yaml` | **بلا تعديل** | لا علاقة للـ Runner به؛ و`AUTO_MIGRATE "0"` يبقى كما هو. |
| `package.json` | **بلا تعديل كودي** | قد يُضاف سكربت `db:migrate:run` يشغّل الـ Runner محليًا للاختبار فقط (اختياري). التبعية الوحيدة للـ Runner هي `pg` (موجودة أصلًا `^8.13.0`) — بلا تبعيات جديدة. |
| `docs/API.md` | **تعديل توثيقي** | توثيق مسار الترحيل الجديد ودور `/setup-check` المتبقي (انظر §4). |

---

## §2 — المعمارية المقترحة

```
صاحب المشروع (المشغّل الوحيد)
  │  1. يوافق كتابةً على: البيئة + الالتزام + ملف الترحيل + SHA-256 المعتمدة
  │     (الموافقة خارج GitHub — في المحادثة/السجل المعتمد، كما اليوم)
  ▼
GitHub Actions — مستودع moqawel-pro-preview (خاص)
  │  workflow_dispatch يدوي فقط — لا push ولا pull_request ولا schedule
  │  المدخلات: environment + ref(sha) + migration_file + expected_sha256
  │  + confirm_token (عبارة تأكيد حرفية، مثل: APPLY-TEST-0010)
  ▼
Job واحد: migrate (ubuntu-latest, 2-core)
  │  permissions: contents: read فقط
  │  concurrency: migrate-test (أو migrate-production) — cancel-in-progress: false
  │  أسرار: بيئة/مستودع — MIGRATION_DATABASE_URL فقط
  │  (لا DATABASE_URL إطلاقًا في هذه الوظيفة — ويُفحص غيابه ويفشل مغلقًا إن وُجد)
  ▼
Runner (Node 22 + pg من node_modules — بلا تبعيات جديدة)
  │  1. حارس URL (معمّم من db-url-guard.mjs)
  │  2. فحص ما قبل التنفيذ (قراءة فقط، على اتصال الترحيل نفسه)
  │  3. التحقق من SHA-256 + SHA الالتزام + قائمة الملفات البيضاء
  │  4. قفل استشاري 727270 على مستوى قاعدة البيانات
  │  5. migrate() — معاملة واحدة لكل ملف + schema_migrations
  │  6. فحوص ما بعد التنفيذ (قراءة فقط)
  │  7. حدث system.migrate في audit_log (عند النجاح فقط)
  │  8. بيان تشغيل موقّع (JSON) → Artifact (بلا أسرار)
  ▼
Neon — قاعدة الاختبار moqawel_test (مشروع moqawel-pro-test)
  (والإنتاج لاحقًا — غير موصول حتى حسم الخطة، انظر §14)
```

**مبادئ معمارية ملزمة:**

1. **الـ Runner عميل قاعدة بيانات فقط، لا خادم:** لا يتصل بـ Render إطلاقًا، ولا يستدعي أي HTTP، ولا يعدّل أي كود في الخادم. فشل Render أو توقفه لا يؤثر في الترحيل.
2. **اتصال واحد قصير العمر:** `pg.Client` واحد (لا Pool) يُفتح بعد كل الفحوص التي لا تحتاج اتصالًا، ويُغلق في `finally` — كما في `migrate.mjs:7–21`.
3. **لا أسرار في أي مخرجات:** الـ Runner ينقّي سلسلة الاتصال من كل رسالة خطأ ومن كل سجل (على نمط `redact()` في `hosted-check-lib.mjs:44–45`)، ولا يطبع إلا الحقول الأربعة للفحص وبوليانات المطابقة وبصمات SHA-256.
4. **فشل مغلق في كل خطوة:** أي فحص فاشل يوقف التشغيلة قبل أي كتابة، وبرمز خروج غير صفري؛ وGitHub يعلّم التشغيلة Failed.
5. **البيئة هي حدود الثقة:** كل بيئة لها سرّها الخاص ومتغيراتها الخاصة؛ ولا يوجد أي مسار كودي يقرأ سرّ بيئة من بيئة أخرى؛ وحارس URL يرفض أي مضيف/قاعدة لا يطابقان البيئة المطلوبة.
6. **التشغيلة نفسها هي سجل التدقيق الأول:** سجل تشغيل GitHub (المشغّل + المدخلات + الوقت + السجلات) غير قابل للتعديل بعد وقوعه؛ وبيان التشغيل Artifact هو السجل الثاني؛ وحدث `system.migrate` في `audit_log` هو الثالث (عند النجاح فقط).

---

## §3 — مخطط تدفق التنفيذ (تشغيلة واحدة)

1. **الموافقة المسبقة (خارج GitHub):** صاحب المشروع يعتمد كتابةً: البيئة (`test`)، وSHA الالتزام (`f231e1cd6…` أو الأحدث المعتمد)، وملف الترحيل (`0010_m15_core.sql`)، وبصمته SHA-256 المعتمدة (`b8c1a6a4…` لهذا الملف). بلا هذه الأربعة لا تبدأ أي تشغيلة.
2. **نسخة احتياطية قبل التطبيق (يدويًا، خارج الـ Workflow):** المشغّل ينفّذ `node scripts/backup.mjs backup <dir>` برابط المالك على قاعدة الاختبار، ويتحقق من الـ manifest. هذه خطوة تشغيلية إلزامية قبل أول تطبيق لـ 0010؛ والـ Runner نفسه يتحقق من وجود نسخة حديثة؟ لا — لا يستطيع الـ Runner التحقق من نسخة خارج قاعدة البيانات؛ فيُسجَّل وجود النسخة كمدخل يدوي (`backup_manifest_sha256`) يُطبع في البيان. (بديل مستقبلي: خطوة نسخ داخل الـ Workflow نفسه — مرفوض الآن لأنه يتطلب رابط مالك ثانيًا للنسخ ومسار تخزين آمن؛ انظر §13.5.)
3. **التشغيل اليدوي:** المشغّل يفتح Actions ← `migrate.yml` ← Run workflow، ويختار الفرع `test`، ويدخل: `environment=test`، و`ref` = SHA الالتزام المعتمد، و`migration_file=0010_m15_core.sql`، و`expected_sha256` = البصمة المعتمدة، و`confirm_token` = عبارة التأكيد الحرفية. أي مدخل ناقص أو مخالف للنمط يُرفض فورًا.
4. **الفحص 0 — سلامة الشجرة:** `actions/checkout` بالـ `ref` المدخل؛ ثم `git rev-parse HEAD` يجب أن يساوي `ref`؛ و`git status --porcelain` يجب أن يكون فارغًا؛ و`git hash-object db/migrations/<file>` يُحسب ويُقارن بـ `expected_sha256`.
5. **الفحص 1 — حارس URL:** تحليل `MIGRATION_DATABASE_URL` (دون طباعتها): البروتوكول `postgres:`؛ ومسار من مقطع واحد؛ والمضيف المطبَّع (بلا لاحقة `-pooler`) يساوي `MIGRATION_DB_HOST` المتوقع للبيئة؛ وقاعدة البيانات تساوي `MIGRATION_DB_NAME` المتوقعة؛ والدور (`username`) يساوي الدور المتوقع (`neondb_owner` للاختبار)؛ ورفض أي مضيف معاينة/إنتاج مغلقًا. أي عدم تطابق ← إيقاف قبل أي اتصال.
6. **الفحص 2 — غياب اتصال التطبيق:** إن كان `DATABASE_URL` مضبوطًا في بيئة الوظيفة يُفشل التشغيلة فورًا (لضمان عدم استخدام اتصال التطبيق بدل اتصال الترحيلات — انظر §13.3).
7. **الفحص 3 — هوية الاتصال الفعلي (يغلق فجوة الإثبات):** اتصال واحد بالمتغير نفسه، والاستعلام الوحيد المسموح:
   `SELECT current_database() AS database_name, current_user AS migration_role, session_user AS session_role, rolbypassrls FROM pg_roles WHERE rolname = current_user;`
   ويُطبع الحقول الأربعة فقط. المطلوب للاختبار: `moqawel_test` / `neondb_owner` / `neondb_owner` / `true`. أي اختلاف ← إيقاف.
8. **الفحص 4 — حالة الترحيلات:** قراءة `schema_migrations` (إن وجد): الملفات المطبَّقة وبصماتها؛ ورفض أي ملف مطبَّق ببصمة مختلفة عن ملف الشجرة (كما في `migrate.mjs:15`)؛ وإن كان الملف المطلوب مطبَّقًا أصلًا ببصمة مطابقة ← إنهاء ناجح «already applied» بلا أي كتابة؛ ورفض أي ملف `.sql` في `db/migrations` ليس في القائمة البيضاء للبيئة.
9. **الفحص 5 — القفل:** `SELECT pg_try_advisory_lock(727270)` على اتصال الترحيل نفسه؛ وإن أعاد `false` ← تشغيلة ترحيل أخرى قائمة ← إيقاف برسالة صريحة (بلا انتظار وبلا إعادة محاولة تلقائية).
10. **التنفيذ:** `migrate(url, dir, { lockKey: 727270 })` — معاملة واحدة لكل ملف (N-13) + تسجيل البصمة داخل المعاملة نفسها. القفل الاستشاري محمول على الاتصال نفسه طوال التشغيلة ويُحرَّر في `finally`.
11. **فحوص ما بعد التنفيذ (قراءة فقط، على الاتصال نفسه):** عدد الصفوف في `schema_migrations` والبصمات؛ ووجود الأدوار الثلاثة وسماتها الست (`rolsuper/rolbypassrls/rolcreatedb/rolcreaterole/rolcanlogin/rolinherit`)؛ وFORCE RLS على الجداول الـ13 (`pg_class.relforcerowsecurity`)؛ وRLS بلا FORCE على `memberships` و`audit_log` و`sessions` و`company_roles` و`role_permissions` و`bootstrap_claims` و`company_creation_requests`؛ ووجود دوال `verified_*` و`lock_active_membership` و`create_company`؛ وعدد صفوف `allowed_transitions` (= 10)؛ ووجود عمود `paid_by` وقيدي CHECK لـ `cert:pay`. أي فشل ← التشغيلة Failed (والترحيل نفسه قد يكون مطبَّقًا — انظر §9).
12. **حدث التدقيق:** `INSERT INTO audit_log(company_id, actor_user_id, action) VALUES (NULL, NULL, 'system.migrate')` في معاملة منفصلة **بعد** نجاح الترحيل وفحوص ما بعد التنفيذ — مسموح به لأنه في قائمة الأحداث المسماة في 0010 (§G، السطر 1353) و`current_user` هو المالك. عند الفشل لا يُكتب أي حدث (فلا يوجد اسم حدث فشل في القائمة المسماة — انظر §8).
13. **البيان والتسليم:** كتابة `migration-run-manifest.json` (انظر §8) ورفعه Artifact (الاحتفاظ 90 يومًا)؛ وطباعة ملخص نهائي بلا أسرار؛ وإغلاق الاتصال؛ ورمز خروج 0.

---

## §4 — الملفات الحالية التي ستتأثر

الجرد الكامل في §1.9. التفصيل الملزم هنا:

### 4.1 `scripts/migrate.mjs` — تعديل صغير (إلزامي)

1. **قفل استشاري اختياري:** توقيع جديد `migrate(url, dir, opts = {})`؛ وإن ضُبط `opts.lockKey` (عدد صحيح) يُنفَّذ `SELECT pg_try_advisory_lock($1)` فور الاتصال وقبل `CREATE TABLE IF NOT EXISTS schema_migrations`؛ وإن أعاد `false` يُرمى خطأ صريح «migration lock held by another run»؛ ويُحرَّر القفل في `finally` بعد إغلاق الحلقة (القفل بمستوى الجلسة ويزول بإغلاق الاتصال، لكن التحرير الصريح يوثّق النية). المفتاح المقترح **727270** — متميز عن 727271 (قفل الجلسة) و727272 (قفل M5) و727273 (قفل المعاملة المقفلة) فلا يتعارض مع أي منها.
2. **قائمة بيضاء للملفات:** وسيط `opts.allowedFiles` (مصفوفة أسماء)؛ وأي ملف `.sql` في المجلد ليس فيها يُفشل التشغيلة قبل أي تطبيق. هذا يمنع تطبيق ملف زُلّ عن طريق الخطأ في المجلد.
3. **وضع `dry-run`:** وسيط `opts.dryRun` — ينفّذ كل الفحوص حتى القفل ثم يتوقف قبل أول `BEGIN`، ويطبع قائمة الملفات التي كانت ستُطبَّق. يُستخدم في اختبارات الـ Runner دون كتابة.
4. **لا تغيير** في منطق المعاملات ولا في جدول `schema_migrations` ولا في فحص البصمة المخزنة — لأن أي تغيير هناك يمس كل مسارات الترحيل القائمة.

### 4.2 `scripts/db-url-guard.mjs` — تعديل صغير (إلزامي)

تعميم الدالة إلى `assertDatabaseUrl(url, { host, database, role })` تقبل
المضيف وقاعدة البيانات والدور المتوقعين كوسيطين، مع الإبقاء على كل فحوص
التطبيع الحالية (تطبيع `-pooler`، ورفض النقطة الختامية، ورفض المسار متعدد
المقاطع، ورفض loopback في الإنتاج). وتُبقى `assertPreviewDatabaseUrl` كما هي
غلافًا متوافقًا (لأن الخادم و`backup.mjs` يعتمدان عليها) — فلا ينكسر أي
مستدعٍ حالي.

### 4.3 `docs/API.md` — تعديل توثيقي (إلزامي مع الاعتماد)

توثيق مسار الترحيل الجديد، ودور `/setup-check` المتبقي (فحص صحة قاعدة
جديدة فقط)، وتحذير صريح بأن `AUTO_MIGRATE` يبقى `"0"` وأن أي إعادة تفعيل
لـ `AUTO_MIGRATE=1` محظورة دون قرار مستقل.

### 4.4 بلا تعديل

`apps/api/src/server.ts` و`apps/api/src/setupcheck.ts` و
`scripts/hosted-check-lib.mjs` و`scripts/backup.mjs` و`render.yaml` و
`package.json` (عدا سكربت اختياري) — انظر §1.9. وأي تعديل لاحق في
`/setup-check` (فصل الترحيل عنه) يتطلب قرارًا مستقلًا بعد اعتماد الـ Runner
وثبوت عمله على الاختبار.

---

## §5 — الملفات الجديدة المقترحة

| المسار المقترح | الغرض | الحجم التقريبي |
|---|---|---|
| `.github/workflows/migrate.yml` | الـ Workflow: التشغيل اليدوي فقط، والمدخلات، والـ concurrency، وخطوات الفحص والتنفيذ والبيان | ~150 سطرًا |
| `scripts/migrate-runner.mjs` | الـ Runner: نقطة دخول التشغيلة — يرتّب الفحوص، ويستدعي `migrate()`، ويكتب البيان، ويخرج برمز مناسب | ~350 سطرًا |
| `scripts/migrate-preflight.mjs` | فحص ما قبل التنفيذ + فحوص ما بعد التنفيذ (قراءة فقط) — يُستورد من الـ Runner ومن الاختبارات | ~250 سطرًا |
| `scripts/migrate-manifest.mjs` | بناء بيان التشغيل والتحقق منه (هيكل موحّد، بلا أسرار) — اختياري كملف مستقل أو جزء من الـ Runner | ~80 سطرًا |
| `apps/api/tests/migrate-runner.test.ts` | اختبارات الـ Runner (انظر §10) | ~400 سطر |
| `docs/MIGRATION_RUNNER.md` | دليل التشغيل للمشغّل: الموافقة المسبقة، والمدخلات، وقراءة البيان، وإجراءات الفشل | ~150 سطرًا |

**ملاحظة بنيوية:** الـ Runner وملفاته سكربتات `.mjs` خالصة (Node 22 + `pg`)،
بلا إطار عمل وبلا تبعيات جديدة — على نمط `scripts/migrate.mjs` و
`scripts/backup.mjs` القائمين. ولا يُنشأ أي Workflow آخر (لا CI ولا نشر)
ضمن هذا التصميم.

---

## §6 — تصميم Workflow (`.github/workflows/migrate.yml`)

### 6.1 الأحداث

```yaml
on:
  workflow_dispatch:
    inputs:
      environment:
        description: "Target environment (test only until production is wired)"
        required: true
        type: choice
        options: [test]          # production تُضاف لاحقًا بقرار مستقل فقط
      ref:
        description: "Approved commit SHA to migrate from (full 40-hex)"
        required: true
        type: string
      migration_file:
        description: "Migration file name, e.g. 0010_m15_core.sql"
        required: true
        type: string
      expected_sha256:
        description: "Approved SHA-256 of the migration file (from the approval record, NOT computed here)"
        required: true
        type: string
      backup_manifest_sha256:
        description: "SHA-256 of the pre-apply backup manifest (operator attestation)"
        required: true
        type: string
      confirm_token:
        description: "Literal confirmation phrase, e.g. APPLY-TEST-0010"
        required: true
        type: string
```

**لا يوجد أي محفّز آخر:** لا `push` ولا `pull_request` ولا `schedule` ولا
`workflow_call`. والـ Workflow لا يعمل إلا بضغطة إنسان يملك صلاحية الكتابة
في المستودع — وهذه الضغطة نفسها هي بوابة الاعتماد التشغيلية على خطة Free
(بديل required reviewers غير المتاح — انظر §0 و§13).

### 6.2 الصلاحيات والـ concurrency

```yaml
permissions:
  contents: read          # قراءة الشجرة فقط — بلا كتابة في المستودع إطلاقًا
concurrency:
  group: migrate-${{ inputs.environment }}
  cancel-in-progress: false   # تشغيلة ثانية تنتظر ولا تُلغي الأولى أبدًا
```

- الـ Job الوحيد `migrate` يعمل على `ubuntu-latest` (2-core — الأرخص، انظر §11).
- `environment: test` يُذكر في الـ Job **فقط بعد** حسم خطة الحساب (§14)؛
  وعلى خطة Free يُحذف حقل `environment` من الـ YAML مؤقتًا (لأن GitHub
  سيتجاهل/يرفض إعدادات بيئة غير موجودة — والأخطر أنه **سينشئ بيئة بلا
  حماية** إن ذُكر اسم غير موجود؛ انظر تحذير الوثائق في §0)، وتُؤخذ الأسرار
  من أسرار المستودع في هذه المرحلة الانتقالية (انظر §6.3).
- **تحذير موثق من الوثائق الرسمية:** «Running a workflow that references
  an environment that does not exist will create an environment with the
  referenced name... the newly created environment will not have any
  protection rules or secrets configured.» — فاسم البيئة يجب أن يُنشأ
  ويُكوَّن يدويًا أولًا، ويُطابَق حرفيًا في الـ YAML، قبل أول تشغيلة.

### 6.3 الأسرار (حسب الخطة — انظر §14)

| الخطة | بيئة الاختبار | بيئة الإنتاج |
|---|---|---|
| Free (الحالية غير المؤكدة) | سر مستودع `TEST_MIGRATION_DATABASE_URL` — يُستخدم في Workflow الاختبار فقط، وحارس URL يرفض أي هدف غير الاختبار | **غير موصول إطلاقًا** — الـ Workflow يرفض `environment=production` (ليست في قائمة الخيارات) |
| Pro | سر بيئة `MIGRATION_DATABASE_URL` في بيئة `test` + سر بيئة منفصل في بيئة `production` + قاعدة فروع النشر (deployment branches) | تُوصَل بعد قرار مستقل، بسرّ منفصل تمامًا |
| Enterprise | كما في Pro + required reviewers + wait timer + منع تجاوز المسؤولين | تُوصَل بعد قرار مستقل |

- **قاعدة ملزمة في كل الخطط:** سرّ بيئة لا يظهر إطلاقًا في سجلات أخرى، ولا
  يُمرَّر كمدخل، ولا يُكتب في أي ملف. والـ Runner ينقّيه من كل رسالة خطأ
  (انظر §7.4).
- متغيرات غير سرية لكل بيئة (كمفاتيح `vars` أو ثوابت في الـ Workflow):
  `MIGRATION_DB_HOST` و`MIGRATION_DB_NAME` و`MIGRATION_DB_ROLE` — وهي
  معرّفات عامة لا أسرار.

### 6.4 خطوات الـ Job (بالترتيب)

1. `actions/checkout@v4` (مثبّتة بـ SHA كامل عند التنفيذ) مع `ref: ${{ inputs.ref }}`.
2. `actions/setup-node@v4` — Node 22 (نفس `NODE_VERSION "22"` في `render.yaml`).
3. `npm ci --omit=dev` — التبعية الوحيدة المطلوبة هي `pg` (إنتاجية)؛ وبلا `devDependencies` (ومنها `embedded-postgres`) لتقصير وقت التشغيلة والتكلفة.
4. فحص المدخلات: نمط SHA-256 (64 حرفًا سداسيًا)؛ و`ref` نمط SHA كامل (40 حرفًا)؛ و`confirm_token` يساوي العبارة المتوقعة للبيئة (تُقارن في الـ Runner لا في الـ YAML)؛ واسم الملف يطابق `^[0-9]{4}_[a-z0-9_]+\.sql$`.
5. تشغيل الـ Runner: `node scripts/migrate-runner.mjs` مع المدخلات كوسيطات بيئة (لا كوسيطات سطر أوامر ظاهرة في السجل إلا البصمات).
6. رفع البيان: `actions/upload-artifact@v4` للملف `migration-run-manifest.json` (احتفاظ 90 يومًا) — **دائمًا**، حتى عند الفشل (`if: always()`).
7. فشل التشغيلة برمز غير صفري عند أي فحص فاشل؛ وGitHub يرسل إشعار الفشل للمشغّل.

---

## §7 — تصميم Migration Runner (`scripts/migrate-runner.mjs`)

### 7.1 المدخلات والمخرجات

- **المدخلات (بيئة فقط):** `MIGRATION_DATABASE_URL` (سرّ)؛ و`MIGRATION_DB_HOST` و`MIGRATION_DB_NAME` و`MIGRATION_DB_ROLE` (غير سرية)؛ و`MIGRATION_FILE` و`EXPECTED_SHA256` و`APPROVED_REF` و`CONFIRM_TOKEN` و`BACKUP_MANIFEST_SHA256` (من مدخلات `workflow_dispatch`).
- **المخرجات:** سجل نصي بلا أسرار + ملف `migration-run-manifest.json` + رمز خروج (0 نجاح/تخطٍّ، 1 فشل، 2 فشل إعداد/مدخلات).
- **يُحظر على الـ Runner:** قراءة `DATABASE_URL` (ويفشل إن وُجد مضبوطًا)؛ وقراءة أي ملف خارج `db/migrations` و`scripts`؛ وكتابة أي ملف عدا البيان؛ وأي اتصال شبكي عدا اتصال PostgreSQL الواحد.

### 7.2 خطوات الـ Runner (تقابل §3)

| الخطوة | الفحص | الإجراء عند الفشل |
|---|---|---|
| R0 | المدخلات: الأنماط + `CONFIRM_TOKEN` + `BACKUP_MANIFEST_SHA256` موجود | خروج 2 قبل أي اتصال |
| R1 | `git rev-parse HEAD` == `APPROVED_REF`؛ والشجرة نظيفة | خروج 2 |
| R2 | SHA-256 للملف == `EXPECTED_SHA256` (يُحسب من نسخة الشجرة) | خروج 2 |
| R3 | حارس URL المعمّم (المضيف/القاعدة/الدور المتوقع) | خروج 2 قبل أي اتصال |
| R4 | غياب `DATABASE_URL` في البيئة | خروج 2 |
| R5 | فحص الهوية: الاستعلام القرائي الوحيد + طباعة الحقول الأربعة فقط + المطابقة مع المتوقع | خروج 1 |
| R6 | حالة `schema_migrations` + القائمة البيضاء + بصمات المطبَّق | خروج 1؛ أو «already applied» خروج 0 بلا كتابة |
| R7 | `pg_try_advisory_lock(727270)` | خروج 1 برسالة «قفل مشغول» |
| R8 | `migrate(url, dir, { lockKey: 727270, allowedFiles })` | خروج 1؛ والتفاصيل في §9 |
| R9 | فحوص ما بعد التنفيذ (قراءة فقط) | خروج 1 (والترحيل قد يكون مطبَّقًا — انظر §9.4) |
| R10 | حدث `system.migrate` في `audit_log` (معاملة منفصلة، بعد R9) | تحذير في البيان؛ والتشغيلة تبقى ناجحة إن نجح R9 (الحدث سجل ثانوي لا يبطل الترحيل) |
| R11 | كتابة البيان + رفعه Artifact | خروج 0 |

### 7.3 فحص ما قبل التنفيذ (R5) — يغلق فجوة الإثبات

الاتصال الوحيد قبل الترحيل ينفّذ هذا الاستعلام فقط:

```sql
SELECT
  current_database() AS database_name,
  current_user AS migration_role,
  session_user AS session_role,
  rolbypassrls
FROM pg_roles
WHERE rolname = current_user;
```

ويطبع الـ Runner الحقول الأربعة حرفيًا في السجل وفي البيان. وهذا هو الإثبات
المطلوب أصلًا: الاتصال يتم **عبر قيمة `MIGRATION_DATABASE_URL` المحفوظة
نفسها** (التي سلّمها GitHub للوظيفة كسرّ بيئة)، لا عبر محرر Neon SQL ولا عبر
أي متغير آخر. وأي اختلاف عن المتوقع (`moqawel_test` / `neondb_owner` /
`neondb_owner` / `true` للاختبار) يوقف التشغيلة قبل أي كتابة.

### 7.4 عدم كشف الأسرار

1. GitHub يخفي قيم الأسرار تلقائيًا في السجلات (`***`) — لكن الـ Runner لا
   يعتمد على ذلك وحده.
2. كل رسالة خطأ تمر عبر دالة `redact()` تستبدل سلسلة الاتصال كاملةً (وكل
   جزء منها: المضيف، والدور، وكلمة المرور) بـ `***` قبل الطباعة — على نمط
   `hosted-check-lib.mjs:44–45` و`setupcheck.ts:32`.
3. لا يُطبع المضيف الكامل إطلاقًا؛ وتُطبع فقط بوليانات المطابقة
   (`host_matches: true/false`).
4. البيان (JSON) لا يحوي إلا البصمات والبوليانات والأسماء — انظر §8.
5. الـ Artifact الوحيد هو البيان؛ ولا تُرفع أي نسخة من السجلات الخام ولا أي
   ملف من `db/migrations` (موجودة أصلًا في المستودع).
6. اختبار سلبي إلزامي (انظر §10): حقن سلسلة اتصال وهمية في الخطأ والتحقق
   من عدم ظهور أي جزء منها في السجل.

### 7.5 التعامل مع انقطاع الاتصال والنتائج غير المؤكدة

- **أثناء فحص (R5/R6/R9):** إعادة محاولة واحدة بعد 5 ثوانٍ للخطأ العابر
  (`ECONNRESET`/`ETIMEDOUT` أثناء الاتصال الأول فقط)؛ وإن تكرر ← خروج 1
  بلا أي كتابة. هذه الفحوص قراءة فقط فإعادة المحاولة آمنة.
- **أثناء الترحيل (R8):** بلا إعادة محاولة تلقائية إطلاقًا. `migrate.mjs`
  يدير كل ملف في معاملته؛ وانقطاع الاتصال أثناء ملف يرجع ذلك الملف بالكامل
  (PostgreSQL يرجع المعاملة غير المكتملة). والـ Runner بعد أي فشل ينفّذ
  **استعلام الحالة أولًا** على اتصال جديد: قراءة `schema_migrations` وطباعة
  الملفات المطبَّقة فعلًا؛ ثم يخرج 1. وإعادة التشغيل اليدوية لاحقًا آمنة
  (الملفات المطبَّقة تُتخطى؛ والملف الفاشل يُعاد من أوله).
- **فشل `COMMIT` نفسه (commit_unknown):** كما في `server.ts` (`runTx`) —
  النتيجة غير معروفة؛ والـ Runner **لا يعيد المحاولة**؛ بل يستعلم عن
  `schema_migrations`: إن كان صف الملف موجودًا ببصمة مطابقة فالملف مطبَّق؛
  وإن غاب فالملف لم يُطبَّق؛ ويُسجَّل الحكم في البيان صراحةً
  (`commit_outcome: confirmed_applied | confirmed_not_applied | unknown`)؛
  وإن بقي `unknown` (تعذّر الاستعلام) فالتشغيلة Failed ويُمنع أي تدخل يدوي
  عدا قراءة الحالة والاستعادة من النسخة (انظر §9.5).

---

## §8 — نموذج سجل الترحيلات والتدقيق

### 8.1 بيان التشغيل (`migration-run-manifest.json`)

```json
{
  "format": "moqawel-migration-run-1",
  "run": {
    "github_run_id": 123456789,
    "github_run_number": 7,
    "actor": "esm134578-commits",
    "repository": "esm134578-commits/moqawel-pro-preview",
    "ref": "f231e1cd6d2e7e4d62598d7b05b995fdc16cc331",
    "workflow": ".github/workflows/migrate.yml",
    "started_at": "2026-12-01T20:00:00Z",
    "finished_at": "2026-12-01T20:03:11Z"
  },
  "target": {
    "environment": "test",
    "database": "moqawel_test",
    "role": "neondb_owner",
    "rolbypassrls": true,
    "host_matches_expected": true,
    "database_matches_expected": true,
    "role_matches_expected": true
  },
  "migration": {
    "file": "0010_m15_core.sql",
    "expected_sha256": "b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8",
    "actual_sha256": "b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8",
    "sha256_match": true,
    "applied": ["0010_m15_core.sql"],
    "already_applied": false,
    "commit_outcome": "confirmed_applied"
  },
  "preflight": { "identity_ok": true, "guard_ok": true, "lock_acquired": true },
  "postflight": {
    "schema_migrations_rows": 10,
    "roles_ok": true,
    "force_rls_tables": 13,
    "rls_no_force_tables": 7,
    "allowed_transitions_rows": 10,
    "cert_pay_checks_ok": true
  },
  "backup": { "manifest_sha256": "<بصمة بيان النسخة المدخلة>" },
  "result": "succeeded",
  "audit_log_event": "system.migrate"
}
```

- البيان **بلا أسرار بالتصميم**: لا سلسلة اتصال ولا مضيف ولا كلمة مرور ولا
  مفتاح. واختبار سلبي يفحص البيان نصيًا بحثًا عن أي جزء من السلسلة.
- يُرفع Artifact من الـ Workflow (احتفاظ 90 يومًا)؛ وتُحفظ نسخة منه في
  مجلد تقارير المراجعة (بقرار منفصل — الرفع إلى المستودع العام يتطلب
  موافقة مستقلة كالمعتاد).

### 8.2 سجل التدقيق في قاعدة البيانات

- عند النجاح فقط: `INSERT INTO audit_log(company_id, actor_user_id, action) VALUES (NULL, NULL, 'system.migrate')` — في قائمة الأحداث المسماة في 0010 (§G، السطر 1353)، و`current_user` هو المالك فيُقبل.
- عند الفشل: **لا يُكتب أي حدث** — لأن القائمة المسماة لا تحوي اسم حدث فشل، وكتابة حدث باسم غير مسمّى سيرفضها المحفز؛ والسجل المعتمد للفشل هو سجل تشغيل GitHub + البيان.
- **تحذير صريح:** حدث `system.migrate` لا يحمل هوية المشغّل البشري (actor ‏NULL حسب تصميم أحداث النظام)؛ والربط بين الحدث والإنسان يتم عبر بيان التشغيل (حقل `actor`) لا عبر `audit_log`. وهذا قيد تصميمي موثق لا عيب خفي.

---

## §9 — حالات الفشل وكيفية التعامل معها

| # | الحالة | الكشف | الإجراء | حالة قاعدة البيانات بعدها |
|---|---|---|---|---|
| F1 | مدخل خاطئ (بصمة/التزام/عبارة تأكيد) | R0–R2 | خروج 2 قبل أي اتصال | بلا مساس إطلاقًا |
| F2 | حارس URL يرفض (مضيف/قاعدة/دور مخالف) | R3 | خروج 2 قبل أي اتصال | بلا مساس |
| F3 | `DATABASE_URL` مضبوط في الوظيفة | R4 | خروج 2 | بلا مساس |
| F4 | فحص الهوية يفشل أو يختلف (قاعدة/دور/`rolbypassrls=false`) | R5 | خروج 1 | بلا مساس (قراءة فقط) |
| F5 | ملف مطبَّق ببصمة مختلفة (تعديل بعد التطبيق) | R6 | خروج 1 | بلا مساس |
| F6 | ملف `.sql` غير متوقع في المجلد | R6 | خروج 1 | بلا مساس |
| F7 | القفل الاستشاري مشغول (تشغيلة أخرى) | R7 | خروج 1 برسالة صريحة؛ بلا انتظار | بلا مساس من هذه التشغيلة |
| F8 | فشل ملف أثناء الترحيل (خطأ SQL/قيد/فحص §L) | R8 | `ROLLBACK` للملف؛ واستعلام الحالة؛ وخروج 1 | الملف الفاشل غير مطبَّق؛ والملفات السابقة الناجحة باقية مطبَّقة (معاملاتها اكتملت) |
| F9 | انقطاع الاتصال أثناء الترحيل | R8 | بلا إعادة محاولة؛ واستعلام الحالة على اتصال جديد؛ وخروج 1 | كما في F8 (المعاملة غير المكتملة تُرجع) |
| F10 | فشل `COMMIT` (نتيجة غير مؤكدة) | R8 | بلا إعادة محاولة؛ واستعلام `schema_migrations` للحكم؛ وتسجيل `commit_outcome` في البيان | تُحسم بالاستعلام؛ وإن بقيت غير معروفة يُمنع التدخل عدا القراءة والاستعادة |
| F11 | فشل فحص ما بعد التنفيذ | R9 | خروج 1؛ والترحيل يبقى مطبَّقًا؛ ولا يُكتب حدث `system.migrate` | مطبَّق لكن غير موثَّق — يُعالج كحادثة (انظر §9.4) |
| F12 | انقطاع أثناء كتابة البيان/رفعه | R11 | التشغيلة Failed؛ والبيان قد يكون ناقصًا | الترحيل مطبَّق؛ والسجل المعتمد هو سجل GitHub + `schema_migrations` |
| F13 | انقطاع أثناء حدث `system.migrate` | R10 | تحذير في البيان؛ والتشغيلة ناجحة | الترحيل مطبَّق وموثَّق في البيان؛ والحدث قيد ثانوي |

### 9.4 حالة F11 — ترحيل مطبَّق لكن فحص ما بعد التنفيذ فشل

هذه أخطر حالة: الترحيل اكتمل لكن أحد الفحوص (مثلًا عدد جداول FORCE RLS
≠ 13) فشل. الإجراء:

1. لا يُعاد تشغيل الـ Runner تلقائيًا (الملف صار `already applied` وسيُتخطى).
2. تُفتح حادثة مراجعة يدوية: قراءة `schema_migrations` + فحوص §L من 0010
   يدويًا (قراءة فقط) لتحديد الفرق.
3. القرار بيد صاحب المشروع وحده: إما قبول الفرق بتوثيق (إن كان فحصًا
   خاطئًا لا خللًا)، أو الاستعادة من نسخة ما قبل التطبيق وإعادة التشغيلة
   (انظر §9.5). ولا يُسمح بأي DDL يدوي «لإصلاح» الفرق.

### 9.5 التراجع (Rollback)

- **لا يوجد ترحيل عكسي مختبر** — 0010 بلا down-migration، وهذا قيد صريح
  (انظر §13.5). التراجع الوحيد الموثوق هو **الاستعادة من نسخة ما قبل
  التطبيق** عبر `scripts/backup.mjs restore` إلى قاعدة فارغة أُعيد إنشاؤها
  وطُبّقت عليها 0001–0009 — على نمط تمرين الاستعادة الناجح 2026-12-01
  (~13:59 EET) والمسار الموثق في ترويسة 0010 («Rollback: restore the
  pre-migration backup into a freshly recreated database and re-apply
  0001-0009»).
- بعد بدء استخدام الكائنات الجديدة (جلسات/عضويات/صلاحيات عبر `create_company`
  أو غيرها) لا يوجد تراجع آمن أصلًا إلا بقرار مستقل ومراجعة يدوية — والـ
  Runner لا يدّعي غير ذلك.
- نسخة ما قبل التطبيق إلزامية قبل أول تطبيق لـ 0010 (مدخل
  `backup_manifest_sha256` في §6.1)؛ وبلا نسخة موثقة يرفض الـ Runner
  التشغيلة.

---

## §10 — خطة الاختبارات الأمنية والتكاملية

كل الاختبارات على مثيلات embedded-postgres مؤقتة (كما في الاختبارات
الحالية) — بلا أي اتصال بقاعدة اختبار حية وبلا أسرار حقيقية. الملف الجديد
`apps/api/tests/migrate-runner.test.ts`:

### 10.1 اختبارات وحدة (الـ Runner بلا شبكة)

- U1: حارس URL المعمّم — يقبل المضيف المجمّع والمباشر، ويرفض مضيف المعاينة، وقاعدة خاطئة، ودورًا خاطئًا، وبروتوكولًا خاطئًا، ومسارًا متعدد المقاطع، وغياب المتغيرات المتوقعة (على نمط `scripts/db-url-guard.test.mjs` الحالي 104 اختبارًا).
- U2: فحص المدخلات — بصمة قصيرة/غير سداسية، و`ref` قصير، و`confirm_token` خاطئ، واسم ملف مخالف للنمط — كلها خروج 2.
- U3: تنقية الأسرار — خطأ مصطنع يحوي السلسلة كاملةً يُمرَّر عبر `redact()` ولا يظهر منه أي جزء (المضيف/الدور/كلمة المرور/القاعدة) في المخرجات.
- U4: البيان — بناؤه من حالة مصطنعة لا يحوي أي حقل سرّي؛ وفحص نصي يرفض البيان إن احتوى أي جزء من سلسلة اختبار.
- U5: غياب `DATABASE_URL` — وجوده في البيئة يفشل التشغيلة قبل أي اتصال.

### 10.2 اختبارات تكامل (مثيل مؤقت + 0001–0009 + 0010 من حزمة المراجعة)

- I1: تشغيلة كاملة ناجحة على قاعدة فارغة — كل الملفات تُطبَّق، و`schema_migrations` تحوي 10 صفوف ببصمات مطابقة، وفحوص ما بعد التنفيذ خضراء، وحدث `system.migrate` موجود.
- I2: إعادة التشغيل — «already applied» بلا أي كتابة (عدد صفوف `schema_migrations` ثابت، وحدث `system.migrate` لا يتكرر).
- I3: ملف مطبَّق ببصمة مختلفة — فشل قبل أي تطبيق جديد.
- I4: ملف `.sql` غريب في المجلد — فشل قبل أي تطبيق.
- I5: تزامن — تشغيلتان متزامنتان على المثيل نفسه: واحدة تنجح والأخرى تفشل برسالة القفل الصريحة (بلا تداخل وبلا `23505` غامض).
- I6: انقطاع أثناء ملف — قتل الاتصال أثناء تطبيق 0010 (على نمط `migration-interruption.test.ts` وR-F4) — الملف يُرجع بالكامل، و`schema_migrations` بلا صف له، وإعادة التشغيل تنجح.
- I7: فشل `COMMIT` (محاكاة) — الحكم يأتي من استعلام الحالة لا من إعادة المحاولة.
- I8: فحص الهوية بدور خاطئ — اتصال بدور `mq_server` (بلا BYPASSRLS) يفشل في R5 قبل أي كتابة.
- I9: فحص الهوية بقاعدة خاطئة — اتصال بقاعدة أخرى يرفضه الحارس قبل الاتصال.
- I10: فحوص ما بعد التنفيذ — إسقاط سياسة RLS يدويًا بعد الترحيل ثم إعادة فحوص R9 وحدها يجب أن تفشل (إثبات أن الفحوص تكشف الخلل فعلًا لا أنها تمر دائمًا).

### 10.3 اختبارات أمنية

- S1: محاولة تمرير `DATABASE_URL` بدل `MIGRATION_DATABASE_URL` — تُرفض في R4 (غياب المتغير الصحيح) وفي R3 (الدور ليس مالكًا).
- S2: ملف ترحيل ببصمة مختلفة عن المعتمدة — يُرفض في R2 حتى لو كان الملف صحيحًا نحويًا.
- S3: تشغيلة من `ref` غير المعتمد — تُرفض في R1 حتى لو كانت البصمة صحيحة (البصمة وحدها لا تكفي).
- S4: تسرب الأسرار — تشغيلة كاملة بخطأ مُفتعل في كل خطوة، وفحص كل سطر من السجل والبيان بحثًا عن أي جزء من السلسلة.
- S5: صلاحيات GitHub — الـ Workflow بلا `permissions: write` إطلاقًا؛ وفحص ثابت (grep) يرفض أي `permissions:` أوسع من `contents: read` في ملف الـ Workflow.
- S6: عزل البيئات — تشغيلة اختبار بسرّ اختبار لا يمكنها الوصول إلى قاعدة أخرى: الحارس يرفض أي مضيف/قاعدة غير المتوقعين؛ واختبار بمتغيرات إنتاج وهمية يفشل في R3.

### 10.4 اختبار قبول حي (بعد اعتماد التصميم — بموافقة مستقلة)

تشغيلة واحدة على قاعدة الاختبار الحية `moqawel_test` بملف 0010 وبصمته
المعتمدة، بعد نسخة احتياطية موثقة؛ ثم فحوص ما بعد التنفيذ + مسبار العزل
القائم (`hosted-check-lib.mjs` بخيار `--no-migrate`) كخطوة منفصلة. وهذه
التشغيلة نفسها هي التي تغلق فجوة إثبات هوية الاتصال نهائيًا (R5 يطبع
الحقول الأربعة من الاتصال الفعلي).

---

## §11 — تحليل التكلفة والمخاطر

### 11.1 التكلفة (GitHub Actions)

> **مصدر الأرقام:** مصادر ثانوية متعددة متسقة (dev.to وruns-on وthepricer
> وdevopsness وnx.dev — كلها تنقل وثائق GitHub، مقروءة نوفمبر 2026). لم
> تُقرأ صفحة أسعار GitHub الرسمية مباشرةً في هذه المراجعة — **فيجب إعادة
> التحقق من صفحة الأسعار وقت الاعتماد** قبل أي التزام مالي.

| البند | القيمة (حسب المصادر الثانوية) |
|---|---|
| الخطة المجانية — الحوسبة المضمّنة للمستودعات الخاصة | **$12 شهريًا** (تعادل 2,000 دقيقة Linux 2-core) — وتُعاد شهريًا ولا تتراكم |
| Linux 2-core (`ubuntu-latest`) بعد الحصة | **$0.006 / دقيقة** |
| Linux 1-core (`ubuntu-slim`) | $0.002 / دقيقة |
| Windows 2-core | $0.010 / دقيقة |
| macOS | $0.062 / دقيقة |
| المستودعات العامة (standard runners) | مجانية بلا حد |
| Self-hosted runners | مجانية (بلا حوسبة مضمّنة) |
| تخزين Artifacts | 500 MB مجانًا على Free |

**تقدير التشغيلة الواحدة (اختبار):** checkout ‏(~10 ثوانٍ) + `npm ci --omit=dev` ‏(~40–90 ثانية) + فحوص وتنفيذ 0010 ‏(~10–30 ثانية) ≈ **2–4 دقائق محاسَبية** (كل وظيفة تُقرَّب للدقيقة الكاملة). التكلفة: **$0.012–0.024 للتشغيلة** بعد استنفاد الحصة، و**$0 فعليًا داخل الحصة**.
**تقدير شهري:** 10 تشغيلات × 4 دقائق = 40 دقيقة ≈ **$0.24 بعد الحصة** —
أي أن الحصة المجانية ($12 ≈ 2,000 دقيقة) تكفي ~500 تشغيلة شهريًا. والحصة
**مشتركة بين كل المستودعات الخاصة للحساب** وتُستهلك أيضًا من أي استخدام
آخر لـ Actions — فيجب مراقبة الاستهلاك في صفحة Billing قبل أن يُفترض أن
التشغيلات مجانية دائمًا.
**تقليل التكلفة:** `npm ci --omit=dev` (بلا `embedded-postgres`)؛ و`actions/cache` لـ `~/.npm` (تخزين Cache حتى 10 GB لكل مستودع على Free)؛ وعدّاء `ubuntu-latest` الأرخص؛ وبلا أي `schedule` أو تشغيل تلقائي.

### 11.2 المخاطر

| # | الخطر | الاحتمال | الأثر | التخفيف في التصميم |
|---|---|---|---|---|
| K1 | تسرب سرّ الاتصال عبر سجل/Artifact | متوسط (خطأ بشري في الطباعة) | حرج (وصول كامل لقاعدة الاختبار) | تنقية `redact()` + اختبار S4 + GitHub يخفي الأسرار + بيان بلا أسرار بالتصميم |
| K2 | تشغيلة على قاعدة خاطئة (معاينة/إنتاج) | منخفض (حارس + فحص هوية) | حرج | حارس URL + فحص R5 + قائمة بيئات مقيدة + بلا سرّ إنتاج موصول أصلًا |
| K3 | تشغيلتان متزامنتان | منخفض | متوسط (ملفات متداخلة) | `concurrency` + قفل استشاري 727270 |
| K4 | ترحيل جزئي (انقطاع) | منخفض | متوسط | معاملة لكل ملف + استعلام الحالة + بلا إعادة محاولة عمياء |
| K5 | ترحيل غير قابل للتراجع | مؤكد (بالتصميم) | مرتفع | نسخة إلزامية قبل التطبيق + تراجع بالاستعادة فقط (موثق كقيد) |
| K6 | خطة GitHub تتغير (الأسعار/البيئات) | متوسط | منخفض–متوسط | إعادة التحقق وقت الاعتماد؛ والتصميم لا يعتمد على ميزة مدفوعة لبيئة الاختبار |
| K7 | توقف GitHub Actions أو انقطاع الشبكة أثناء الترحيل | منخفض | متوسط | معاملة لكل ملف + استعلام الحالة؛ والترحيل نفسه لا يعتمد على استمرار الـ Workflow حيًا بعد `COMMIT` |
| K8 | دور المالك `neondb_owner` يملك BYPASSRLS (يتجاوز RLS) | مؤكد (موثق) | متوسط | الـ Runner يستخدمه للترحيل فقط؛ ولا يُمنح لأي دور تطبيقي؛ وفحوص R9 تتحقق من أن أدوار التطبيق بلا BYPASSRLS |
| K9 | سرّ اختبار في سرّ مستودع (على Free) يراه أي Workflow في المستودع | منخفض (لا Workflows أخرى) | متوسط | لا يُنشأ أي Workflow آخر؛ وسرّ الإنتاج لا يوضع إطلاقًا حتى حسم الخطة |
| K10 | تعديل ملف 0010 بعد الاعتماد وقبل التشغيلة | منخفض | حرج | التحقق من SHA-256 مقابل البصمة المعتمدة + SHA الالتزام (R1–R2) |
| K11 | Neon يقيّد الوصول بالـ IP مستقبلًا | منخفض (الميزة Scale فقط؛ والمشروع Free) | متوسط | فحص الاتصال في R5 يفشل مغلقًا قبل أي كتابة؛ ولا يلزم أي تغيير في التصميم الآن |

---

## §12 — مقارنة مختصرة: التصميم الجديد مقابل الآلية الحالية (`/setup-check`)

| البعد | الآلية الحالية (`/setup-check` + Render) | التصميم الجديد (GitHub Actions Runner) |
|---|---|---|
| مكان التنفيذ | داخل خادم التطبيق المنشور على Render | عدّاء GitHub مستضاف — بلا أي اعتماد على Render |
| الاعتماد على خطة Render | Shell محظور على Free؛ وOne-off Job يتطلب مفتاح API وخطة مدفوعة | لا يعتمد على Render إطلاقًا |
| طريقة التشغيل | طلب HTTP بمفتاح مشترك (`SETUP_CHECK_KEY`) | `workflow_dispatch` يدوي + مدخلات موافقة + عبارة تأكيد |
| هوية المشغّل | غير مسجلة (المفتاح مشترك) | مسجلة في سجل التشغيل (actor) وفي البيان |
| سجل التدقيق | سطر `console.log` في سجلات Render | سجل تشغيل GitHub + Artifact بيان + حدث `system.migrate` في `audit_log` |
| التحقق من SHA-256 المعتمدة | غير موجود (إلا بمتغير بيئة غير مضبوط) | إلزامي (R2) مقابل بصمة من وثيقة الاعتماد |
| منع التزامن | علامة `running` في ذاكرة عملية واحدة | `concurrency` في الـ Workflow + قفل استشاري 727270 في قاعدة البيانات |
| إثبات هوية الاتصال | غير موجود (يفترض أن المتغير صحيح) | فحص R5 بالاستعلام القرائي على الاتصال نفسه |
| حماية الهدف الخاطئ | حارس `PREVIEW_DB_HOST`/`PREVIEW_DB_NAME` فقط (لقيمتي المعاينة) | حارس معمّم بالمضيف/القاعدة/الدور لكل بيئة + غياب `DATABASE_URL` |
| الفشل وانقطاع الاتصال | غير قابل للاستئناف عبر HTTP؛ وبلا تقرير حالة | استعلام الحالة بعد الفشل + `commit_outcome` في البيان + بلا إعادة محاولة عمياء |
| فحوص ما بعد التنفيذ | مسبار عزل يكتب صفوفًا وهمية (ليس قراءة فقط) | فحوص قراءة فقط (RLS/الأدوار/الشهادات)؛ والمسبار الكاتب خطوة منفصلة اختيارية |
| التكلفة | $0 (ضمن خطة Render المجانية) لكن بلا وسيلة تنفيذ | ~$0.02 للتشغيلة بعد الحصة؛ و$0 داخل حصة Free ($12 شهريًا) |
| ما لا يغيّره | — | لا يمس RLS ولا العزل ولا الخادم ولا `AUTO_MIGRATE` ولا `render.yaml` |

---

## §13 — النقاط الحرجة (إجابات صريحة)

### 13.1 التكلفة المحتملة

انظر §11.1. الخلاصة: بيئة الاختبار **فعليًا مجانية** ضمن حصة Free
($12 شهريًا ≈ 2,000 دقيقة Linux) عند الاستخدام المتوقع (~40 دقيقة
شهريًا). والخطر المالي الوحيد هو استنفاد الحصة من استخدام آخر لـ Actions
في الحساب — فيُراقب الاستهلاك في صفحة Billing. ولا توجد أي تكلفة Render
إضافية (التصميم لا يستخدم Render إطلاقًا). والأرقام من مصادر ثانوية متسقة
— **تُعاد قراءتها من صفحة أسعار GitHub وقت الاعتماد**.

### 13.2 صلاحيات اتصال Neon المطلوبة — وهل نحتاج دورًا مستقلًا للترحيلات؟

**التوصية: الاستمرار برابط `neondb_owner` لبيئة الاختبار؛ ولا يُنشأ دور
مستقل `mq_migrate` الآن.** والأدلة:

1. كل كائنات 0001–0009 مملوكة لـ `neondb_owner`؛ و0009 يمنح `mq_app` إلى
   `current_user` (أي المالك نفسه)؛ وترويسة 0010 (§L) تشترط صراحةً «applying
   as the role that ran 0001-0009». دور جديد لا يملك هذه الكائنات لا يستطيع
   `ALTER` عليها — فالانتقال إليه يتطلب نقل ملكية (DDL إضافي) أو إعادة
   إنشاء قاعدة الاختبار من الصفر.
2. 0010 يتطلب `CREATEROLE` (لإنشاء `mq_server` و`mq_ops`) و`BYPASSRLS`
   لنشر §M(c) لـ `cert:pay` — والدليل الموثق (§4.10 في حزمة v4.2): على مالك
   NOBYPASSRLS يدرج نشر `cert:pay` **صفر صفوف بصمت** ولا فحص §L يكشفه.
   فدور ترحيل بلا BYPASSRLS سيُسكت جزءًا من 0010 دون أن يفشل الترحيل.
   وهذا وحده يمنع تبديل الدور دون إعادة اختبار 0010 كاملًا على الدور
   الجديد.
3. `neondb_owner` مثبَت حيًا (22:17 EET) أنه يملك `rolbypassrls=true` على
   `moqawel_test` — والفحص R5 يعيد إثبات ذلك في كل تشغيلة عبر الاتصال
   نفسه.
4. **ما يلزم التحقق منه حيًا قبل اعتماد أي دور مستقل مستقبلًا:** إنشاء
   الدور بسماته الست؛ ونقل ملكية كل الكائنات إليه؛ وتطبيق 0001–0010 كاملًا
   به على قاعدة اختبار جديدة؛ وإثبات أن نشر §M(c) يدرج الصفوف المتوقعة
   (لا صفرًا بصمت)؛ وإثبات أن §L تمر؛ وإثبات أن `backup.mjs` (الذي يشترط
   مالكًا) يعمل به. وكل ذلك خارج نطاق هذا التصميم.
5. دور `mq_ops` القائم (مشغّل، بلا BYPASSRLS) لا يصلح للترحيلات: لا يملك
   `CREATEROLE` ولا ملكية الكائنات، ومنحه ذلك يحوّله إلى مالك ثانٍ بلا
   فائدة.

### 13.3 ضمان عدم استخدام اتصال التطبيق بدل اتصال الترحيلات

أربع طبقات مستقلة، وأي واحدة تكفي وحدها للرفض:

1. **الفصل في التعريف:** وظيفة الترحيل لا يُعرَّف لها `DATABASE_URL`
   إطلاقًا (لا سرّ ولا متغير)؛ والـ Runner يفحص غيابه ويفشل إن وُجد (R4).
2. **فحص ما قبل التنفيذ (R5):** الدور الفعلي للاتصال يجب أن يساوي الدور
   المتوقع (`neondb_owner`) — واتصال التطبيق بدور `mq_server` يفشل هنا
   قبل أي كتابة.
3. **حارس URL (R3):** المضيف والقاعدة والدور المتوقعون للبيئة؛ واتصال
   التطبيق (مضيف/قاعدة مختلفان في الإنتاج، ودور مختلف في الاختبار) يُرفض.
4. **فصل الأسرار:** سرّ الترحيل وسرّ التطبيق (إن وُجد لاحقًا) اسمان
   مختلفان في نطاقين مختلفين؛ ولا يوجد أي كود ينسخ أحدهما إلى الآخر.

### 13.4 حماية قاعدة البيانات من الترحيل الجزئي أو الفشل في منتصف التنفيذ

1. **معاملة واحدة لكل ملف (N-13):** `migrate.mjs:16` — أي فشل داخل ملف
   يرجع الملف كاملًا؛ و`INSERT` في `schema_migrations` داخل المعاملة
   نفسها فلا يسجَّل ملف لم يكتمل.
2. **فشل مغلق:** أي فحص قبل التنفيذ يوقف التشغيلة قبل أول `BEGIN`.
3. **استعلام الحالة بعد الفشل:** قراءة `schema_migrations` تحدد بدقة ما
   طُبّق وما لم يُطبَّق؛ والبيان يسجّل ذلك.
4. **نسخة ما قبل التطبيق إلزامية** (مدخل `backup_manifest_sha256`)؛
   والتراجع الوحيد الموثوق هو الاستعادة منها (انظر §9.5).
5. **القيد المتبقي (موثق):** `schema_migrations` نفسه يُنشأ في autocommit
   قبل الحلقة (`migrate.mjs:10`) — فإن فشل الاتصال بين إنشاء الجدول وأول
   ملف يبقى جدول فارغ؛ وهو آمن (إعادة التشغيل تملؤه) لكنه يعني أن «لا شيء
   طُبّق» ليست هي الحالة الوحيدة بعد الفشل المبكر — والبيان يميّز الحالتين.

### 13.5 الترحيلات غير القابلة للتراجع

- 0010 بلا down-migration، وهذا **قيد صريح لا عيب يُخفى**: التراجع الوحيد
  هو الاستعادة من نسخة ما قبل التطبيق إلى قاعدة أُعيد إنشاؤها مع 0001–0009
  (المسار الموثق في ترويسة 0010 وفي تمرين الاستعادة 2026-12-01).
- بعد بدء استخدام الكائنات الجديدة (جلسات/عضويات/صلاحيات) لا يوجد تراجع
  آمن أصلًا إلا بقرار مستقل ومراجعة يدوية.
- الـ Runner لا يكتب أي DDL «إصلاحي» يدويًا؛ وأي فرق بعد الترحيل يُعالج
  كحادثة (انظر §9.4) لا بإصلاح صامت.
- **توصية مستقبلية (خارج هذا التصميم):** عند بدء M1، يُطلب من كل ترحيل
  جديد أن يوثّق في ترويسة ملفه: هل هو قابل للتراجع؟ وكيف؟ — قبل اعتماده.

### 13.6 هل يمكن تنفيذ التصميم دون تغيير آلية RLS أو إضعاف عزل الشركات؟

**نعم — ويثبت ذلك الفحص لا الادعاء:**

1. الـ Runner لا ينفّذ أي DDL عدا ملفات الترحيل المعتمدة نفسها؛ ولا يمنح
   أي صلاحية؛ ولا يغيّر أي سياسة RLS؛ ولا يمنح `BYPASSRLS` لأي دور
   تطبيقي (فحص R9 يتحقق من أن `mq_app` و`mq_server` و`mq_ops` بلا
   BYPASSRLS وبلا superuser).
2. اتصال الترحيل (المالك) يتجاوز RLS بطبيعته — لكنه لا يُستخدم إلا في
   التشغيلة، ولا يصل إليه أي كود تطبيق؛ والخادم ما زال يتصل بـ `mq_server`
   ويخضع لـ RLS كما قبل (بلا أي تغيير في `server.ts`).
3. فحوص ما بعد التنفيذ (R9) تعيد التحقق من FORCE RLS على الجداول الـ13
   ومن RLS بلا FORCE على الجداول السبعة — أي أن أي إضعاف عرضي للعزل
   سيفشل التشغيلة علنًا.
4. حدث `system.migrate` في `audit_log` لا يمس أي شركة (company ‏NULL)
   ولا يفتح أي مسار لقراءة بيانات مستأجر.

### 13.7 التحقق من أن اتصال Workflow نفسه يستهدف قاعدة الاختبار فعلًا

أربع طبقات، كلها قبل أي كتابة:

1. **حارس URL (R3):** المضيف المطبَّع يساوي `MIGRATION_DB_HOST`
   المتوقع، والقاعدة تساوي `MIGRATION_DB_NAME`، والدور يساوي
   `MIGRATION_DB_ROLE`. المضيف نفسه هو بصمة المشروع (المجمّع `c-10`
   لمشروع الاختبار مقابل `c-9` لمشروع المعاينة) — فيُطبع فقط بوليان
   المطابقة لا المضيف.
2. **فحص الهوية (R5):** `current_database()` و`current_user` و
   `session_user` و`rolbypassrls` من الاتصال نفسه — مطبوعة حرفيًا في
   السجل والبيان.
3. **حالة الترحيلات (R6):** قراءة `schema_migrations` — قاعدة اختبار
   تحمل 0001–0009 ببصماتها المعروفة؛ وقاعدة أخرى (فارغة أو مختلفة)
   ستظهر فرقًا واضحًا قبل التطبيق.
4. **فصل الأسرار:** سرّ الاختبار لا يمكنه الوصول إلى غير هدفه لأنه
   سلسلة اتصال كاملة (مضيف + قاعدة + دور) — وليس مجرد كلمة مرور عامة.
   وسرّ الإنتاج غير موجود أصلًا في أي مكان في هذا التصميم.

---

## §14 — التوصية النهائية

**التوصية: التصميم صالح للتنفيذ لبيئة الاختبار فقط — بعد 6 تعديلات
إلزامية — ولا يُنفَّذ أي جزء منه قبل موافقة مستقلة على التصميم نفسه
وعلى كل تعديل.**

### التعديلات الإلزامية قبل التنفيذ

| # | التعديل | السبب |
|---|---|---|
| T1 | **تثبيت خطة حساب GitHub** (`esm134578-commits`): هل هي Free أم Pro؟ (لم يُتحقق منها في هذه المراجعة) | تحدد إن كانت Environments متاحة أصلًا؛ وعلى Free لا Environments إطلاقًا (انظر §0) |
| T2 | **استبدال بوابة required reviewers** ببوابة التشغيل اليدوي + المدخلات (`expected_sha256` + `ref` + `confirm_token`) + توثيق الموافقة المسبقة خارج GitHub | required reviewers غير متاحة للمستودعات الخاصة إلا على Enterprise (وثائق رسمية مقروءة 2026-12-01) |
| T3 | **تأجيل أي سلك للإنتاج**: قائمة خيارات `environment` تحوي `test` فقط؛ ولا سرّ إنتاج في أي مكان؛ ولا يُضاف `production` إلا بقرار مستقل بعد حسم الخطة | بلا خطة Pro على الأقل لا توجد أسرار بيئة للإنتاج أصلًا |
| T4 | **تثبيت إصدارات Actions بـ SHA كامل** (`actions/checkout` و`actions/setup-node` و`actions/upload-artifact`) وقت التنفيذ من مستودعاتها الرسمية | الوثيقة لا تخترع بصمات؛ والتثبيت يمنع استبدال الإصدار تحتها |
| T5 | **إعادة التحقق من أسعار GitHub وقت الاعتماد** (الحصة $12 والدقيقة $0.006 من مصادر ثانوية) | الأسعار تتغير؛ والتصميم المالي يعتمد عليها |
| T6 | **إثبات الاتصال من عدّاء GitHub إلى Neon** في أول تشغيلة تجريبية (فحص R5 نفسه) قبل أي ترحيل فعلي — فإن رفض Neon الاتصال (قيد شبكي مستقبلي) تتوقف الخطة كلها | Neon يقبل `0.0.0.0` افتراضيًا اليوم (الميزة Scale فقط)، لكن هذا لم يُتحقق حيًا من عدّاء GitHub |

### ما لا يحتاج تعديلًا

- منطق الترحيلات (`migrate.mjs`) سليم أساسًا؛ والتعديل المطلوب فيه صغير
  وموضعي (قفل + قائمة بيضاء + `dry-run`).
- آلية RLS والعزل وسياق الجلسات لا تُمس إطلاقًا.
- الاستمرار بدور `neondb_owner` للترحيلات على الاختبار صحيح (انظر §13.2).

### ما يُرفض في هذا التصميم

- إنشاء Workflow قبل اعتماد التصميم (ممنوع في التفويض أصلًا).
- وضع سرّ إنتاج في أسرار المستودع على خطة Free (بلا عزل بيئات).
- الاعتماد على «الأسرار وحدها تكفي» بلا حارس URL وبلا فحص هوية وبلا بيان.
- أي مسار يمر عبر Render (Shell أو One-off Job أو `/setup-check`) لتنفيذ
  الترحيل بعد اعتماد الـ Runner.

---

## §15 — ما لم يُتحقق منه (صراحةً)

1. **خطة حساب GitHub** (`esm134578-commits`): Free أم Pro أم غيرها — لم
   تُتحقق (لا وصول API لنقاط الفوترة؛ وطلب `actions/permissions` أعاد 403).
2. **هل GitHub Actions مفعّلة على المستودع؟** لم تُتحقق (نفس 403 أعلاه).
   التصميم يفترض أنها مفعّلة افتراضيًا على Free — فإن كانت معطلة يلزم
   تفعيلها بقرار مستقل.
3. **أسعار GitHub Actions**: الأرقام في §11.1 من مصادر ثانوية متسقة تنقل
   وثائق GitHub (نوفمبر 2026)؛ ولم تُقرأ صفحة الأسعار الرسمية مباشرةً.
   تُعاد قراءتها وقت الاعتماد.
4. **الاتصال الفعلي من عدّاء GitHub إلى Neon**: لم يُتحقق حيًا (يتطلب
   تشغيلة). الافتراض — قبول Neon لـ `0.0.0.0` افتراضيًا — موثق من وثائق
   Neon (IP Allow ميزة Scale فقط) لكنه لم يُختبر من عدّاء فعلي.
5. **حماية الفرع (branch protection) للمستودعات الخاصة على الخطة الحالية**:
   لم تُتحقق من الوثائق في هذه المراجعة — فإن أُريدت كطبقة إضافية فيلزم
   التحقق من توفرها على خطة الحساب أولًا.
6. **نتائج الاختبارات الموثقة (124/124 و91/91 و104/104 وR-F4)**: منقولة من
   حزم المراجعة السابقة؛ ولم تُعَد تشغيلها في هذه المراجعة (مراجعة قراءة
   فقط بلا تنفيذ).
7. **حالة قاعدة الاختبار الحية الآن** (`moqawel_test`: هل ما زالت تحمل
   0001–0009 فقط؟ وهل توجد صفوف تجريبية؟): لم تُفحص في هذه المراجعة (بلا
   أي اتصال بقاعدة بيانات). الـ Runner يفحص ذلك في R6 قبل أي تطبيق.
8. **بصمات إصدارات Actions** (`actions/checkout` وغيرها): لم تُثبَّت هنا
   عمدًا — تُؤخذ من المستودعات الرسمية وقت التنفيذ (انظر T4).

---

## المصادر

- المستودع `esm134578-commits/moqawel-pro-preview` — فرع `test` عند
  `f231e1cd6` (مقروء عبر GitHub API للقراءة فقط 2026-12-01)؛ وملف
  `0010_m15_core.sql` متحقق ببصمته `b8c1a6a4…`.
- حزم المراجعة v1–v4.2 وحزمة الأدلة وحزمة الإغلاق (لنتائج الاختبارات
  والقرارات التصميمية المعتمدة) — منقولة لا معاد فحصها.
- GitHub Docs — Managing environments for deployment (مقروءة مباشرةً
  2026-12-01): قيود Environments وrequired reviewers على المستودعات الخاصة.
- GitHub Docs (عبر مصادر ثانوية متسقة، نوفمبر 2026): أسعار Actions
  والحوسبة المضمّنة — تُعاد قراءتها وقت الاعتماد.
- Neon Docs — Manage projects (IP Allow افتراضيًا `0.0.0.0`؛ والميزة
  Scale فقط).
- Render Docs — One-off Jobs (الإنشاء عبر API فقط؛ وجدول `planId` بلا
  خطة مجانية) — من بحث سابق 2026-12-01.

---

*نهاية الوثيقة — تصميم فقط، بلا تنفيذ، بانتظار مراجعة صاحب المشروع
وموافقته المستقلة.*
