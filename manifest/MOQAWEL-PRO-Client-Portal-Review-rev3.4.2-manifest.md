# بيان حزمة المراجعة — MOQAWEL PRO — Client Portal Design Corrections rev3.4.2

**التاريخ:** 30 نوفمبر 2026
**الغرض:** بيان كل ملف في الحزمة: اسمه وحجمه وعدد أسطره وبصمة SHA-256 — محسوبة من الملفات المحلية قبل التسليم، دون أي تعديل على المحتوى.

**عدد الملفات (موحد):** 16 ملفًا في ثلاث فئات لا تتداخل: 9 ملفات مراجعة (تقارير rev3.4.2 — البنود 1–9) + 5 ملفات مرجعية (الوثيقة الأصلية + الهوية v2 + الهوية v3 + اللقطتان — البنود 10–14) + ملفا تسليم (README + هذا البيان — في §2). ولا ملف يُحتسب مرتين: فهذا البيان ليس من ملفات المراجعة التسعة ولا من المراجع؛ وREADME ليس تقريرًا ولا مرجعًا؛ وبيان الملفات والبصمات (البند 9) تقرير لا بيان تسليم. وملفات rev3.4.1 التسعة وبيانها محفوظة في المستودع نفسه دون تغيير (انظر بيان rev3.4.1 في `manifest/`)؛ والمستودع بعد رفع rev3.4.2 يحوي 26 ملفًا.

## 1. ملفات الحزمة (14 ملفًا)

| # | الملف | الأسطر | الحجم (بايت) | SHA-256 |
|---|---|---|---|---|
| 1 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2.md` | 1000 | 93,977 | `37d73e8b3b4f8ecdd6b8893f5653269d4eef95b461dd8a0fa98eb15a2991e5cf` |
| 2 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-diff-report.md` | 147 | 28,613 | `b8ede520dc536d2519d8c3abd5c09493dc8d7192129cda73d513bde56d45b9a0` |
| 3 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-final-review.md` | 241 | 42,023 | `9f2b14670128288b48845d35290fbff0b26865b5c887fb71bd95a6cc24683954` |
| 4 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-open-points-log.md` | 90 | 16,734 | `7cd79233e4d494cf2396426bf6613996190436d8d404391baeb5f57a878ac12b` |
| 5 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-section9-matching-table.md` | 98 | 13,617 | `956803f39b70ec03043040b9858dd235ad34e8ec60e66ec6d3545b117b89aab4` |
| 6 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-line-anchors-audit.md` | 143 | 13,951 | `113877f482070d4fa5c917fc9398b2da2f1b4c54c3deb73f8c1dfb5418d88c0e` |
| 7 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-color-count-table.md` | 172 | 10,930 | `9de414b222c14c9bc0f1affb95a04bd6f18efedf6a57aec68d016385368da95d` |
| 8 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-verification-log.md` | 66 | 16,173 | `84826967c71e364cd6fee8d1e2f6ae18659db2737f194bb5b22c98039fb7ac69` |
| 9 | `moqawel-pro-client-portal-design-20261130-corrections-list-rev3.4.2-files-and-fingerprints.md` | 46 | 5,357 | `4a19ec0ae24f070206360090e6dac07fa8efd9ab6bc2bb87a2d6bff3901b3fec` |
| 10 | `moqawel-pro-client-portal-design-20261130.md` | 848 | 123,721 | `8647b57a59f9647f410960823ec99824cf19859a28d8bcc790b76a062b9d862d` |
| 11 | `moqawel-pro-visual-identity-proposal-20261130-v2.md` | 684 | 68,180 | `f2199cb3aae977bc28debcbb537fc44f50fedbc3946b8e04cb73cbcb2be67034` |
| 12 | `moqawel-pro-visual-identity-proposal-20261130-v3.md` | 455 | 54,240 | `1a89ecad76f6eaeb6e0c11327d1f351fe063718062a6f6a843677a743e7a0564` |
| 13 | `IMG-20261130-WA0001.jpg` | لا ينطبق (صورة) | 125,932 | `8d84b3ec60ef4fb651e5e297ef3e19e723e24045ebba0acffef1326ed2868af8` |
| 14 | `IMG-20261130-WA0002.jpg` | لا ينطبق (صورة) | 134,924 | `a803039f0fe760b0381298dbd41552be695d582094adb3c375c08ca2537a7203` |

## 2. ملفات التسليم (ليست من ملفات الحزمة نفسها)

| الملف | ملاحظة |
|---|---|
| `README.md` | دليل الحزمة — بصمته وحجمه في رسالة التسليم. |
| هذا البيان (`MOQAWEL-PRO-Client-Portal-Review-rev3.4.2-manifest.md`) | بصمته وحجمه في رسالة التسليم — فالملف لا يحمل بصمته الذاتية داخله. |

## 3. ملاحظات

- عد الأسطر لا ينطبق على اللقطتين (ملفا صور JPG)؛ وينطبق على ملفات Markdown الاثني عشر.
- جميع البصمات أعلاه محسوبة من الملفات المحلية قبل التسليم، ومطابقة لبصمات بيان الملفات والبصمات (البند 9) وسجل التحقق النهائي (البند 8).
- الوثيقة الأصلية (البند 10) والهوية v2 (البند 11) والهوية v3 (البند 12) واللقطتان (البندان 13 و14) رُفعت كما هي دون أي تعديل؛ وأُعيد التحقق من بصماتها في هذه الخطوة.
- لا تُعدَّل أي ملفات في هذه الحزمة إلا بقرار مستقل؛ والتطبيق على الوثيقة الأصلية يحتاج موافقة مستقلة منفصلة بعد اعتماد rev3.4.2.
- التسلسل الزمني للرفع (مصحح في rev3.4.2): أُعدت rev3.4.1 محليًا، ثم رُفعت إلى مستودع المراجعة العام `esm134578-commits/moqawel-pro-client-portal-review-rev3.4.1` في 2026-11-30 ~16:05–16:08 EET، ونُزلت نسخه المنشورة وأُعيد التحقق من بصماتها 16/16 مطابقة (~16:10 EET)؛ وrev3.4.2 تُرفع إلى المستودع نفسه ضمن هذا التكليف. ولا Commit أو Push أو Pull Request أو Merge خارج مستودع المراجعة المستقل.
