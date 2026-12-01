# سجل التزامات فرع `test` في جولة التحقق النهائي وإغلاق M1.5 — v4

المستودع: `esm134578-commits/moqawel-pro-preview` (خاص) — الفرع `test` — الفرع الأساسي `main` عند `d9671a9b8371a7e9c022564b5e33331545a0eac9` (بلا مساس).
الأساس قبل الجولة: `c045253705bdace8d9896f3bc1866d3202832291` (الأب `d06ae3d5` ← الأب `c415e3ce`).

كلا الالتزامين دُفعا عبر Git Data API (موصل `custom.github`) و**مُتحقق منهما بعد الدفع**: المرجع `test` عند رأس الالتزام، والأب مطابق، وكل بصمة blob مطابقة لـ `git hash-object` المحلي.
بلا ملف ترحيل في أي التزام، وبلا تعديل 0001–0009، و`main` بلا مساس.

## الالتزام A — إصلاحات الخادم + R-F4 + اختبارا الأداء

- SHA: `8f15500b14a32db78b971ec7e9047a3b770e4bd3`
- الأب: `c045253705bdace8d9896f3bc1866d3202832291`
- الرسالة: «M1.5 v4: server review fixes (D1-D7), R-F4 kill test, session-lock perf tests (test branch)»
- سكربت الدفع: `~/workspace/custom-connectors/custom.github/bin/push_test_m15v4_fixes.py`

| الملف | blob SHA-256 | الأسطر (split) | البايتات |
|---|---|---|---|
| `apps/api/src/server.ts` | `3f7088769c9a84e15eb0e59bf71eaa7fffdff06f` | 687 | 51,223 |
| `scripts/migrate.mjs` | `3ceadde355e2bcbd86e744e152c47eba43ea3882` | 23 | 1,675 |
| `scripts/hosted-check-lib.mjs` | `8e6d35ae6c730d4d6589d88c6aeafad5b4786df0` | 185 | 16,122 |
| `apps/api/tests/server-integration.test.ts` | `93f2dfdd20f1e0eb8d33a27b4b5672c1b84636d2` | 393 | 26,991 |
| `apps/api/tests/backup.test.ts` | `1d6f3294f41b47342abbb7407755233f4bad0315` | 473 | 34,564 |

المحتوى: D-V4-02 (رسائل رفض عربية ثابتة بدل رموز داخلية)؛ D-V4-03 (أخطاء 4xx بحالتها)؛ D-V4-04 (ROLLBACK لمسبار `roleA`)؛ D-V4-05 (حجب الرابطين في `hosted-check`)؛ D-V4-06 (finally في `migrate()`)؛ D1 (تحديث تعليقي «EXPECTED TO FAIL»)؛ اختبار R-F4 الحتمي (قفل `ACCESS EXCLUSIVE` + SIGKILL)؛ اختبارا أداء قفل الجلسة.

## الالتزام B — ترحيل E2E + إصلاحا D4 وD-WEB1

- SHA: `5763acb7272cfe7eb607add6bb5bf304058000c1`
- الأب: `8f15500b14a32db78b971ec7e9047a3b770e4bd3`
- الرسالة: «M1.5 v4: migrate e2e scripts to the v4 migration + fix D4 + fix D-WEB1 (web Idempotency-Key)»
- سكربت الدفع: `~/workspace/custom-connectors/custom.github/bin/push_test_m15v4_e2e.py`

| الملف | blob SHA-256 | الأسطر (split) | البايتات |
|---|---|---|---|
| `e2e/m15-setup.mjs` (جديد) | `66e03f58a434426231b131a79352bcd5b93b1300` | 60 | 4,242 |
| `e2e/ui.e2e.mjs` | `0176e8ed9101aa2f0b236a4a9814da17c810e6a8` | 108 | 15,318 |
| `e2e/roles.e2e.mjs` | `df7f510b93052544eb63d12ee6fd1ab4089dbaa0` | 67 | 11,974 |
| `e2e/stock-files.e2e.mjs` | `ec3bab1c670a6fa048e8970556fb9a7706c8445e` | 111 | 23,961 |
| `e2e/mobile-audit.mjs` | `6a75b64455d696202c69a4f6649790f27cb02c84` | 82 | 14,605 |
| `apps/web/src/api.ts` | `c08bae1e0dd0c60dd7d6e2b06e2d54c4b9f4c4f` | 18 | 2,097 |
| `apps/web/src/main.tsx` | `20bce9df3a2ffad8b31db01a9d3dc1e0f6be8b9b` | 272 | 32,068 |

المحتوى: مساعد `e2e/m15-setup.mjs` (يرفض مغلقًا عند غياب 0010 v4 أو اختلاف بصمته `6b4213ff…`؛ وPool تشغيلي كـ `mq_server`)؛ وترحيل السكربتات الأربعة (دعوة لكل تسجيل + مفتاح idempotency لكل إنشاء شركة + إضافة أعضاء عبر API)؛ وإصلاح D4 (المسار الصحيح `POST /api/stock-items` مع `min_qty` وتأكيدات حالة)؛ وإصلاح D-WEB1 (معامل `headers` في `api()` + ترويسة `idempotency-key` في CompanyGate).
