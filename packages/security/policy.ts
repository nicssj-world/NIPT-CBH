import {operationalDataEnabled} from './runtime';
export const ROLES = ["ANC_NURSE", "ANC_SUPERVISOR", "LAB_STAFF", "LAB_CERTIFIER", "CLINICAL_APPROVER", "APP_ADMIN", "IT_OPERATOR", "AUDITOR", "HISTORICAL_VERIFIER"] as const;
export type Role = typeof ROLES[number];
export type Principal = { id: string; roles: readonly Role[]; unitIds: readonly string[]; permissions: readonly string[] };
type Cell = "-" | "Y" | "U" | "R" | "P" | "A" | "L" | "C" | "B";
// Source: Plan §7.2, AL-1/OD-04/OD-13. C remains denied pending a scoped policy decision.
// Eight original matrix columns, followed by separate Historical Verifier permission.
const rows = {
  "case.register.anc": "UU-------",
  "case.registration.void": "YY---Y---",
  "case.register.lab": "--YY-----",
  "intake.link": "--PA---R-",
  "history.draft": "--YY---R-",
  "history.promote": "--CCC--RA",
  "history.read": "CCYY-B-RY",
  "history.send": "-------R-",
  "history.withdraw": "--PA---R-",
  "attempt.resume": "--YY---R-",
  "request.edit": "UULL-----",
  "request.correct": "UUYY---R-",
  "clinical.correct": "---YY--R-",
  "clinical.sop": "---CC--R-",
  "consent.prepare": "UULL-----",
  "consent.sign.patient": "---------",
  "paper.verify": "CCYY---R-",   // Owner 2026-11-14: LAB_STAFF verifies paper request/consent on every case, as LAB_CERTIFIER
  "round.collect": "UUYY---R-",
  "round.attest": "CCCY C--R-".replaceAll(" ", ""),
  "consent.withdraw.receive": "UUYY---R-",
  "consent.withdraw.decide": "---PA--R-",
  "doctor.manage": "YYYYAY-R-",
  "case.read": "UUYYYB-R-",
  "document.request.read": "UUYYYB---",
  "his.scan": "--YY-YYR-",
  "his.conflict.resolve": "--PA---R-",
  "specimen.hold": "--YY---R-",
  "specimen.accept": "--CC---R-",
  "label.print": "--YY-----",
  "batch.assign": "--YY---R-",
  "batch.unlock": "---Y---R-",
  "batch.draft": "--YY---R-",
  "batch.finalize": "--YY---R-",
  "execution.record": "--YY---R-",
  "batch.amend": "--CY---R-",
  "observation.transcribe": "--YY---R-",
  "observation.verify": "--CY---R-",
  "observation.discrepancy": "--PY---R-",
  "document.recall": "--PY---R-",
  "handoff.create": "--YY---R-",
  "handoff.verify": "--YY---R-",
  "handoff.exception": "---PA--R-",
  "document.obsolete.print": "---Y---Y-",
  "downtime.incident": "---A-PPR-",
  "downtime.recover": "--CP---R-",
  "downtime.approve": "---A---R-",
  "downtime.form.register": "--YY---R-",
  "qc.accept": "--CY---R-",
  "slot.disposition": "--PA---R-",
  "qc.record": "--YY---R-",
  "pool.crosscheck": "--YY---R-",
  "pool.approve": "--CY---R-",
  "worksheet.read": "--YY---R-",
  "worksheet.revise": "--PY---R-",
  "material.manage": "--YY---R-",
  "formula.change": "---PA--R-",
  "repeat.order": "--YY---R-",
  "redraw.order": "--YY---R-",
  "attempt.noCall": "--YY---R-",
  "redraw.after.release": "---CC--R-",
  "redraw.cancel": "--PY---R-",
  "round.receive": "--YY---R-",
  "result.import": "--YY-----",
  "result.link.manual": "--PY---R-",   // Owner 2026-11-07 (spec 5.4): a certifier picks the patient alone, so LAB_CERTIFIER holds propose and approve; LAB_STAFF stays propose-only
  // P5: attesting parsed values against the PDF, and evaluating RG/RN in the certifying transaction. Release itself stays
  // `result.certify` / `notice.release`, which remain denied below until AL-5.
  "result.review": "--YY---R-",
  "result.release.check": "---Y---R-",
  "result.certify": "---Y---R-",
  "notice.release": "--CY---R-",
  "result.revise": "--PY---R-",
  "result.read.released": "UUYY-B---",
  // หมายเหตุผลตรวจ (Owner 2026-12-11): the Lab writes a note on an issued result; whoever reads the released result reads the note.
  "result.note.write": "--YY-----",
  "result.read.obsolete": "--YY---R-",
  // ลงผลสปสช. (Owner 2026-11-09): lab staff copy a released result into the NHSO system and record that it was entered.
  "nhso.entry": "--YY-----",
  // ผลตรวจยืนยัน (Confirm) (Owner 2026-11-23): Lab staff record the outlab confirmatory result of a High Risk case; ANC, the clinical approver and
  // the auditor read the list and the concordance figures (case visibility still follows case.read).
  "confirm.read": "RRYYR--R-",
  "confirm.write": "--YY-----",
  // ระบบ Stock น้ำยา (Owner 2026-12-01, port of Stock-BM): LAB_STAFF does everything, including adjust, reverse, lot correction
  // and master data (BM leaves those to its Admin); the auditor reads.
  "stock.read": "--YY---R-",
  "stock.write": "--YY-----",
  // บันทึกการทำลาย (Owner 2026-12-03): LAB_STAFF records and cancels destroyed primary tubes; the auditor reads.
  "destruction.read": "--YY---R-",
  "destruction.write": "--YY-----",
  "his.retry": "--YY-Y-R-",
  "his.reconcile": "--YY--YR-",
  "integration.configure": "-----YYR-",
  "his.production.enable": "----APPR-",
  "res.profile.change": "--P-AP-R-",
  "clinical.rules.change": "---PA--R-",
  "history.cutoff.change": "---PA--R-",
  "user.manage": "----AY-R-",
  "settings.read": "-----Y---",
  "audit.read": "--RRRYRYY",
  "report.export": "-UYY---R-",
  "backup.manage": "------YR-",
  "health.read": "--YYYYYYY",
  "settings.general.change": "-----Y---",
  "settings.integration.propose": "-----PP--",
  "settings.clinical.propose": "---P-----",
  "settings.approve": "----A----",
  "secret.write": "-----YY--",
  // Run Photo Evidence (migration 103): optional evidence of a Run, readable with the Lab worksheet. LAB_STAFF manage their
  // own uploads; LAB_CERTIFIER may correct any upload (service rule). The storage path is an installation/admin concern.
  "photo.read": "--YY---R-",
  "photo.upload": "--YY-----",
  "photo.manage": "--YY-----",
  "photo.storage.configure": "-----YY--",
  // OWNER-LAB-056: bring in / test / activate a report template (approval stays with settings.approve, a different person)
  "report.template.manage": "-----Y---"
} as const;
export const PERMISSION_MATRIX = rows;
export type Action = keyof typeof rows;
export type ResourceScope = { unitId?: string; origin?: "ANC" | "LAB_DIRECT" | "HISTORICAL"; actorId?: string; assignedUserId?: string; state?: string };
export type Operation = "read" | "write" | "propose" | "approve";

// APP_ADMIN is the single system-wide administrator role (owner decision 2026-11-01: Production starts with ONE application
// account). It holds every workspace, laboratory, clinical-review, reporting and configuration action and always acts under its
// own identity and audit actor. It does not inherit: actions denied to everyone (signing as the patient, sending historical
// results, the hard HIS production switch, redraw after release), the Historical Verifier's promotion (historical migration is a
// separate, later decision). Self-approval is allowed (Owner 2026-11-03: nobody needs a second name).
export const APP_ADMIN_RESTRICTED_ACTIONS:ReadonlySet<Action>=new Set<Action>([
  "consent.sign.patient","his.production.enable","history.send","redraw.after.release","history.promote"
]);
export const APP_ADMIN_SYSTEMWIDE_ACTIONS:ReadonlySet<Action>=new Set<Action>((Object.keys(rows) as Action[]).filter(a=>!APP_ADMIN_RESTRICTED_ACTIONS.has(a)));

// Owner 2026-11-27: there is no LAB_CERTIFIER in the system; LAB_STAFF may do everything a LAB_CERTIFIER may (accept QC, review,
// certify and issue reports, send HIS). A LAB_STAFF assignment therefore also carries the LAB_CERTIFIER column of the matrix.
// The database guards accept LAB_STAFF the same way (migration 234).
export const labEffectiveRoles=(roles:readonly Role[]):readonly Role[]=>roles.includes("LAB_STAFF")&&!roles.includes("LAB_CERTIFIER")?[...roles,"LAB_CERTIFIER"]:roles;
export const labCertifierEquivalent=(roles:readonly Role[])=>labEffectiveRoles(roles).includes("LAB_CERTIFIER");

export function authorize(user: Principal, action: string, resource: ResourceScope = {}, operation: Operation = "write"): boolean {
  if (!(action in rows) || !user.roles.length) return false;
  // LAB-UAT-002: settings entry, direct URLs and APIs share this boundary.
  if(action==='settings.read')return user.roles.includes('APP_ADMIN');
  // P1 runtime never enables actual outputs, signing on someone's behalf, historical processing, or certification.
  if (["consent.sign.patient", "his.production.enable", "history.send", "redraw.after.release"].includes(action)) return false;
  if(["result.certify","notice.release"].includes(action)&&!operationalDataEnabled())return false;
  // P5H: history.promote is no longer hard-denied; only the matrix 'A' (approve) cell of HISTORICAL_VERIFIER grants it, and the service additionally
  // requires an active, approved historical_backfill + go_live_cutoff setting, so it stays inert (fail closed) until the Owner decides OD-18/OD-27.
  if (resource.origin === "HISTORICAL" && !["history.read", "audit.read"].includes(action)) return false;
  // Owner 2026-11-03: nobody needs a second name. The person who proposed or recorded something may also verify and approve it (the role matrix still decides who may).
  if (user.roles.includes("APP_ADMIN") && APP_ADMIN_SYSTEMWIDE_ACTIONS.has(action as Action)) return true;
  if(action==='history.draft'&&operationalDataEnabled()&&user.roles.some(role=>role==='LAB_STAFF'||role==='LAB_CERTIFIER'))return true;
  const rule = rows[action as Action];
  return labEffectiveRoles(user.roles).some(role => {
    const cell = rule[ROLES.indexOf(role)] as Cell;
    if (cell === "Y") return true;
    if (cell === "U") {
      if (!resource.unitId) return false;
      // OD-13 explicitly granted cross-unit ANC VIEW only; no implied write scope.
      return user.unitIds.includes(resource.unitId) || (operation === "read" && user.permissions.includes("ANC_VIEW_ALL_UNITS"));
    }
    if (cell === "R") return operation === "read";
    if (cell === "P") return operation === "propose";
    if (cell === "A") return operation === "approve";
    if (cell === "L") return resource.origin === "LAB_DIRECT";
    if (cell === "C" && action === "history.draft") return user.permissions.includes("HISTORICAL_ENTRY");
    return false; // unresolved policy and break-glass are not implicit rights.
  });
}

export function requirePermission(user: Principal, action: string, resource?: ResourceScope, operation?: Operation): void {
  if (!authorize(user, action, resource, operation)) throw new Error("FORBIDDEN");
}
