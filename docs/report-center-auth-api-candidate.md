# Report Center Authentication API — Development Candidate

วันที่ 3 ธันวาคม 2026; branch `feat/report-center-auth-api` จาก main `3cabd56c1ab965546218a809c106fbd81271484e`

Owner อนุมัติให้พัฒนา API บน Branch/PR แยกเพื่อใช้บัญชี NIPT-CBH เป็น Source of Truth ของ LAB Report Center ห้าม Merge หรือ Deploy NIPT โดยไม่ได้รับอนุมัติแยก งานนี้ไม่เชื่อมระบบจริง ไม่สร้าง Installer/Update Package และไม่ทำ Hospital UAT

## Proposed technical contract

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
