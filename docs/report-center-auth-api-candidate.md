# Report Center Authentication API — Development Candidate

วันที่ 3 ธันวาคม 2026; branch `feat/report-center-auth-api` จาก main `3cabd56c1ab965546218a809c106fbd81271484e`

Owner อนุมัติให้พัฒนา API บน Branch/PR แยกเพื่อใช้บัญชี NIPT-CBH เป็น Source of Truth ของ LAB Report Center ห้าม Merge หรือ Deploy NIPT โดยไม่ได้รับอนุมัติแยก งานนี้ไม่เชื่อมระบบจริง ไม่สร้าง Installer/Update Package และไม่ทำ Hospital UAT

## Proposed technical contract

### Source synchronization to main 56880fb (3 December 2026)

Local feature branch rebased from `16c3773a9985ef913ea350b114a55405fa6b7ffc` onto `56880fbf71ae4bc2970a6e925d8d1d92267b8ff4`. The three feature commits replayed without conflicts; `git range-diff` reports identical patches. Main's migration 243, destruction permissions/roles/routes, stock box-label proxy exclusion and printed-task changes are preserved without feature edits. This is a feature-branch synchronization only, not a merge into main or deployment. Business scope is unchanged: an optional, default-disabled identity API provider; the consumer/session/grant controls remain separate incomplete work.

Post-sync validation (3 December, affected browser prerequisite closed 4 December 2026):

- Initial focused 12-file auth/admin/security/permissions/destruction/printed-task/box-label run: **975 PASS / 1 SKIPPED / 1 FAIL**. The missing pinned Playwright headless browser binary prevented the browser-fit assertion from running. Original evidence remains `m9a-source-sync-focused.txt` in parent LAB ignored runtime.
- Downloaded only the pinned development browser and required CLI assets into this clone's ignored `.local/dev/playwright` using the installed official Playwright CLI. Version verified as Chromium 156.0.8078.4 / headless revision 1248. With `PLAYWRIGHT_BROWSERS_PATH` set to the absolute clone `.local/dev/playwright`, reran only `npm run dev:test -- tests/unit/stock-box-label.test.ts`: **8 PASS / 0 FAIL**, exit 0. Evidence: `m9a-source-sync-browser.txt`, `m9a-source-sync-box-label.txt`. Initial failure is retained; the skipped assertion is not a PASS.
- `npm run dev:verify -- --base origin/main`: exit 0, RESULT PASS for Node/dependency consistency, TypeScript, ESLint 11 files, two direct test files and 14 deployment contract files. Migration rehearsal explicitly SKIPPED because the feature diff contains no migration. Evidence: `m9a-source-sync-verify.txt`; clone `.local/dev/runs/verify-20261203T143011Z/verify.json`.
- `npm run build`: exit 0 with eight existing dynamic-filesystem tracing warnings and the nested-checkout root warning. `npm audit --json`: exit 0, zero advisories at every severity. Evidence: `m9a-source-sync-build.txt`, `m9a-source-sync-audit.json`.
- Verified the private PostgreSQL data-directory/port ownership before queries, then applied new main's migration 243 with idempotent `dev:setup -- --skip-seed`, without reset/reseed. Fresh native actual PostgreSQL + Next + trusted TLS front/certificate rejection/direct-backend denial/browser login during two verifier account-lock waits: **4 PASS / 0 FAIL**, exit 0, after build and focused verification ended. Evidence: `m9a-source-sync-setup.txt`, `m9a-source-sync-native.txt`.

These checks are scoped development verification. Full NIPT UI/signing regression, real LAN/certificate rollout, consumer/provider session integration and Hospital UAT remain NOT RUN. Earlier validation sections remain historical evidence for their stated revisions. No push, main merge, product installer/update package or deployment was performed by this synchronization task.

### รอบ security fixes (3 ธันวาคม 2026)

Feature rebase บน main `547d48f2ee288a07186376c459bc9771caa8cfc9` แล้ว; `78b7b613a83a` เป็น replay ของ API ก่อน fixes ข้อความ verification เดิมท้ายเอกสารเก็บเป็นประวัติ ไม่ใช่สถานะล่าสุด

- เปิดได้เมื่อ host-private config มี key/instance เดิมร่วมกับ `NIPT_REPORT_CENTER_PROXY_KEY` (random32-byte base64url แยกจาก client bearer) Native TLS front ลบ header ที่ client ส่งมาและใส่ private hop หลังรับ TLS ส่วน Next backend ตรวจทั้ง hop และ scoped bearer Client Report Center ไม่ได้รับ private hop key ไม่ควรเข้าถึง direct backend และต้องใช้ trusted HTTPS front เสมอ
- Supervisor ต้องส่ง private hop key ให้ web และ proxy ของ instance เดียวกันผ่าน host-private environment; default ไม่มีค่าเป็น disabled ไม่ใช้การตั้ง header HTTPS จากภายนอกเป็นหลักฐานเพียงอย่างเดียว
- จำกัด verify admission 2 งานต่อ web process ก่อนขอ DB connection ไม่มี verifier wait queue เกินกว่านี้คืน429 Healthy successful sign-ins ไม่แตะ throttle row; known failed accounts ใช้ bounded bucket รายบัญชี unknown names ใช้ shared bucket; credential helper เดิมยังตรวจ account lock/version
- Focused auth/admin/security/upgrade รวม PASS34/FAIL0 root รันซ้ำจริง; dev:verify ผ่าน Node/deps/type/ESLint/direct tests/deployment contracts; migration rehearsal SKIPPED ไม่มี migration; buildผ่าน Auditหลัง transitive-only lockfile security fixes known advisories0 direct manifest versions เดิม
- Independent re-review ไม่พบ Critical/Important ใน code fixes คง minor เรื่อง generation เป็น HMAC จาก bearer ที่ consumer รู้ จึงต้อง live verify ก่อนสร้าง session status ไม่ใช่ login proof และต้องทดสอบ elapsed-time budgets เพิ่มเมื่อผูก consumer
- Actual native private PostgreSQL + trusted TLS front + direct backend denial + browser auth ขณะ verifier รอ account locks เคยผ่าน4/0; root rerunพร้อม LAB Ops พบ timeout (1PASS/3FAIL) จึงยังไม่ปิด final verification gate อยู่ระหว่าง controlled rerun ไม่ขยาย timeout เพื่อให้ผ่าน Evidence เก็บแยกใน parent LAB runtime `m9a-root-native-retry.txt` และ `m9a-review-native-repro.txt`

Actual LAN/real credentials/full consumer session/Hospital UAT NOT RUN ไม่มีการ Merge/Deploy NIPT การสร้าง draft PR ไม่ใช่ approval ให้ใช้งานจริง

Controlled root native rerun หลัง LAB Ops จบ PASS4/FAIL0 exit0 (`m9a-root-native-controlled.txt`) และ reviewer rerunอีกสองรอบผ่าน4/0 มีการแก้เฉพาะ test cleanup เพื่อไม่กลบ primary failure ไม่ขยาย timeout ผล timeout รอบแรกยังคงเป็น unexplained timing issue ต้องตรวจซ้ำใน representative load; ไม่อ้างว่าได้แก้ product root cause แล้ว

Root final `dev:verify -- --base main` exit0: typecheck/ESLint18files/dependency consistency PASS; selected35targets รันจริง31 test filesผ่านและ1file skipped, assertions103PASS/2SKIPPED/0FAIL; deployment contracts14files PASS; migration rehearsal SKIPPED (ไม่มี migration) เก็บ `m9a-root-final-verify.txt` และ `.local/dev/runs/verify-20261203T142035Z/verify.json` Auditซ้ำ0ที่ `m9a-root-final-audit.json` License inventory ของ transitive packages ที่เปลี่ยนเป็น MIT/BlueOak-1.0.0 (`m9a-license-check.txt`) ไม่มี runtime/service เพิ่ม ไม่ถือ skipped เป็น PASS

ทุก route เป็น POST JSON ใต้ `/api/integrations/report-center/v1/` ต้องมี HTTPS, Authorization Bearer ที่จำกัดสิทธิ์สำหรับ client นี้ ไม่รับ Origin หรือ Cookie และตอบ no-store ไม่มี browser session/cookie/CORS

| Route | Input | Success |
|---|---|---|
| lookup | `{username}` แบบ exact normalized | `{subject,username}` ไม่คืน roles/permissions หรือ directory dump |
| verify | `{username,password}` | `{subject,username,generation}` เมื่อผ่าน password/enable/lockout/rotation policy เดิม |
| status | `{subject,generation}` | `{active:boolean}` ตามสถานะบัญชีและ generation ปัจจุบัน |

Status codes: 400 INVALID_REQUEST, 401 UNAUTHORIZED_CLIENT หรือ AUTHENTICATION_FAILED, 404 IDENTITY_NOT_FOUND, 429 RATE_LIMITED, 503 AUTH_SERVICE_UNAVAILABLE ไม่มี raw driver/config/credential ใน error body

Disabled by default จนกว่า host-private config จะมี `NIPT_REPORT_CENTER_AUTH_KEY` (random 32-byte base64url) และ `NIPT_REPORT_CENTER_AUTH_INSTANCE` (UUID) ค่านี้ไม่อยู่ใน Git การ Rotate key/instance ทำให้ generation เดิมใช้ไม่ได้ ต้อง Rotate instance เมื่อ restore/เปลี่ยน identity source ก่อนเปิดให้ consumer ใช้งานจริง

Shared credential helper รักษา Argon2/lockout/browser login เดิม API ไม่สร้าง NIPT session ใหม่ การปิด/เปิดบัญชี เปลี่ยน/reset password และ account version เปลี่ยนทำให้ generation เดิมไม่ผ่าน การ logout ของ browser เดียวไม่ใช่ global revocation เพิ่ม version เฉพาะกรณี failed current-password ถึง threshold ที่เดิม revoke ทุก browser session แล้ว เพื่อไม่ให้ federation หลบ user-wide security revocation

Report Center ต้องใช้ local grants/roles/clinical permissions ของตัวเอง ไม่คัดลอก password/hash และไม่ต่อ NIPT DB ต้องตรวจ status ก่อน protected work และ worker side effects; consumer ยังไม่ได้ implement ใน candidate นี้ ไม่มีสิทธิ์ Report Center อัตโนมัติจากการมี NIPT identity

## Actual Development Verification

- Focused auth/admin/security/upgrade regressions: PASS 33 / FAIL 0 ผ่าน `npm run dev:test -- tests/db/report-center-auth.test.ts tests/db/admin-security-review.test.ts tests/db/admin-settings.test.ts tests/db/direct-administration.test.ts tests/db/admin-upgrade.test.ts tests/unit/security.test.ts` ใช้ migrated in-memory PGlite และข้อมูลสมมติ
- `npm run dev:verify -- --base main`: PASS Node/dependencies, TypeScript, ESLint (8 files), direct tests (2 files); deploy contracts/migration rehearsal SKIPPED เพราะไม่ได้แก้ส่วนดังกล่าว ไม่เรียก SKIPPED ว่า PASS
- `npm run build`: PASS มี 8 dynamic-filesystem tracing warnings ใน source paths เดิมที่ไม่ได้แก้ และ warning nested checkout root ไม่มีการ Deploy หรือ Build Installer
- `npm audit`: พบ Critical 1 (`cross-spawn`), Moderate 7 ใน dependency inventory เดิม package.json/lockfile ไม่เปลี่ยน งานแก้ dependency ไม่รวมใน API candidate นี้ ต้องประเมิน/แก้ก่อน Merge/Release
- Independent Review: NOT RUN/BLOCKED เพราะ review sub-agent หยุดด้วย usage limit; author checks และ automated tests ไม่ใช่ independent review
- Actual PostgreSQL concurrency, actual LAN HTTPS/trust/firewall, real credentials/identity server, full NIPT browser regression และ Hospital UAT: NOT RUN

Raw evidence อยู่ใน parent LAB ignored runtime: `m9a-provider-focused.txt`, `m9a-provider-verify.txt`, `m9a-provider-build.txt`, `m9a-provider-audit.json` ไม่มี patient fixtures หรือ secret ใน Candidate

Candidate นี้ยังไม่พร้อม Merge/Deploy ต้อง Independent Review, แก้ audit blockers, ต่อ consumer และทดสอบ end-to-end ใน isolated synthetic environment ก่อน ห้ามตีความ PASS ของ focused tests ว่า Hospital UAT ผ่าน
