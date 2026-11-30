# بيان الملفات والبصمات — حزمة rev3.4.2 (قائمة تصحيحات بوابة العميل)

**التاريخ:** 30 نوفمبر 2026
**الغرض:** الأسطر الفعلية والحجم بالبايت وبصمة SHA-256 لكل ملف في حزمة rev3.4.2، محسوبة من الملفات النهائية نفسها بعد الحفظ — لا منقولة من رسالة سابقة ولا من نسخة أقدم.

**عدد الملفات (موحد):** 11 ملفًا جديدًا أو محدثًا في rev3.4.2 (9 ملفات مراجعة — الجدول 1 — + README المحدث + بيان التسليم الجديد — في بيان التسليم نفسه، لا هنا) + 5 ملفات مرجعية دون تغيير (الوثيقة الأصلية + الهوية v2 + الهوية v3 + اللقطتان — الجدولان 2 و3 — موجودة في المستودع منذ rev3.4.1). ولا ملف يُحتسب مرتين: فبيان التسليم ليس من ملفات المراجعة التسعة ولا من المراجع؛ وREADME ليس تقريرًا ولا مرجعًا؛ وهذا البيان (الملف 9) تقرير لا بيان تسليم. والمستودع بعد رفع rev3.4.2 يحوي **26 ملفًا**: 18 في `corrections/` (9 من rev3.4.1 + 9 من rev3.4.2) + 1 في `original/` + 4 في `references/` + 2 في `manifest/` (بيانا rev3.4.1 وrev3.4.2) + README في الجذر.

## 1. ملفات الحزمة (1–8)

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

## 2. اللقطتان المعتمدتان (مرفقتان في الحزمة — دون تغيير منذ rev3.4.1)

| الملف | الحجم (بايت) | SHA-256 |
|---|---|---|
| `IMG-20261130-WA0001.jpg` | 125,932 | `8d84b3ec60ef4fb651e5e297ef3e19e723e24045ebba0acffef1326ed2868af8` |
| `IMG-20261130-WA0002.jpg` | 134,924 | `a803039f0fe760b0381298dbd41552be695d582094adb3c375c08ca2537a7203` |

## 3. الملفات المرجعية (دون تغيير — أُعيد التحقق من بصماتها في هذه الخطوة)

| الملف | الأسطر | الحجم (بايت) | SHA-256 |
|---|---|---|---|
| الوثيقة الأصلية `moqawel-pro-client-portal-design-20261130.md` | 848 | 123,721 | `8647b57a59f9647f410960823ec99824cf19859a28d8bcc790b76a062b9d862d` |
| الهوية البصرية v2 `moqawel-pro-visual-identity-proposal-20261130-v2.md` | 684 | 68,180 | `f2199cb3aae977bc28debcbb537fc44f50fedbc3946b8e04cb73cbcb2be67034` |
| الهوية البصرية v3 `moqawel-pro-visual-identity-proposal-20261130-v3.md` | 455 | 54,240 | `1a89ecad76f6eaeb6e0c11327d1f351fe063718062a6f6a843677a743e7a0564` |
| rev3.4.1 | 1044 | 88,150 | `9ba1f0d08107b190124eec6ac0a31dd65003e24691016f4b4ee948aba234edcd` |
| rev3.4 | 1014 | 81,515 | `678ad81d2060a7776afefc903a794434118e5b7cb6183a813daebedba41be029` |
| rev3.3 | 934 | 72,220 | `341f1c53e698ea58686270f19d0ba48e20a284979661383d63897cc860638c2f` |
| rev3.2 | 832 | 61,630 | `a9499fe43c6a065e3e8958099817047610c761c119cf6170c0e1550106c5e76a` |
| rev3.1 | 774 | 53,371 | `0ec0c306d3a6fd5dab43d81d369762ac0e35b0f8ace33a377ede972c12292e61` |
| rev3 | 535 | 38,153 | `ae829da0ee86cbb95e206e4d674dba7821a5c234f3b20e826e65de7d8591f333` |
| rev2 | 778 | 134,160 | `9737a44b51c09f0b8a16f1bb2e2d523750dfdf9295556af800c0a860339bffee` |

## 4. بصمة هذا البيان نفسه

هذا البيان هو الملف 9 في الحزمة، ولا يحمل بصمته الذاتية داخله: فإدراج بصمة ملف داخل الملف نفسه يغيّر محتواه وبالتالي يغيّر بصمته، فلا قيمة صحيحة يمكن كتابتها في هذا الموضع. وبصمته الفعلية بعد الحفظ النهائي، مع عدد أسطره وحجمه، مذكورة في رسالة التسليم مع بقية بصمات الحزمة.
