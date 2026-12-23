# ส่ง OUT LAB — outside-lab samples and their results (design)

Date: 2026-12-23 · Owner decisions in conversation · Size: project (lab marking, matching, release gates, attempt
state, migration)

## Intent
Some samples are only registered/received in NIPT-CBH and then sent to an outside lab. The outside lab returns
Final PDFs in **the same report layout** we already parse; only the Lab Number is theirs, so it never matches our
LN, LN Halos or printed Sample ID. Today such a PDF never links automatically (HN + Lab Number required) and,
even when linked by hand, cannot be released because the gates require our own Run, Sequencing and QC evidence.
Meanwhile the sample sits in the lab task list as if it still had to be run here.

Lab staff mark these samples **"ส่ง OUT LAB"** when they send them out. The mark takes them out of the lab task
list, and when the PDF comes back it links by HN only, skips the lab-work checks, and then follows the normal
result flow to HIS and CFS.

## Goals (Owner)
1. LAB can tick **"ส่ง OUT LAB"** on the **case page** (one sample) and on the **lab task list** (many rows at
   once, using its existing row checkboxes).
2. A PDF whose HN belongs to a sample marked ส่ง OUT LAB links by **HN only**; Lab Number, date of birth,
   collection date and GA are ignored.
3. For such a result the **lab steps are skipped** (Run, Sequencing/Bench review, analysis completion, lab QC).
4. **The flow after the PDF returns stays as it is today:** import → "รออนุมัติผลและส่ง HIS" → "ส่ง HIS" → PDF to
   the CFS folder, .res + .ok to the RES folder; "ส่ง HIS อีกครั้ง" works the same.
5. At "ส่ง HIS" the sample becomes **"ออกผลแล้ว"**, like every other result, and the result shows everywhere like
   any released result, in particular the "ดูผลตรวจ" popup (risk table, sex chromosome, fetal sex, fetal fraction,
   ส่ง HIS แล้ว, the three PDF buttons).
6. **No tick at import time** (Owner removed it): the ส่ง OUT LAB mark on the sample is what enables HN-only
   matching.

## Non-goals
- No new report layout or parser change.
- No change for PDFs of samples not marked ส่ง OUT LAB: they keep HN + Lab Number and all gates.
- No change to the .res/.ok/CFS writer or to "ส่ง HIS"; .res still needs the round's .pet.
- No record of which outside lab or dispatch details (not asked).

## Anti-goals
- HN-only matching must never apply to a sample that is not marked ส่ง OUT LAB (that rule is our guard against
  attaching a result to the wrong patient).
- An outside-lab result is never released without the existing human steps: "ส่ง HIS" by a certifier, abnormal
  acknowledgement, consent and identity-issue checks.
- No result may silently pick one of several candidates.

## Approaches
Owner first picked **A** (tick on the existing Results "นำเข้า" import) over B (separate import page) and C
(multi-file upload on the case page, which is one patient). Owner then moved the mark from the import to the
sample itself ("ส่ง OUT LAB" from the case page and the lab task list) and removed the import tick. The import
stays the existing multi-file "นำเข้า" (upload and folder), unchanged for the person importing.

## Decided behaviour
### Marking ส่ง OUT LAB
- Who: users with the lab-receive/assign permission (builder: reuse the permission that guards batch assignment).
- Where: a "ส่ง OUT LAB" button on the case page; on the lab task list, a "ส่ง OUT LAB" action for the ticked rows
  (same checkboxes as label printing; their eligibility rule for this action is the one below).
- Eligible: current round, latest attempt in state `Ready` (received, not in a Batch), non-EQA, non-historical.
  Ineligible rows in a batch are reported per row; the others are marked.
- Effect: the attempt leaves the lab task list / batch assignment immediately; the registry and case page show
  status **"ส่ง OUT LAB"** while waiting for the result.
- **"ยกเลิกส่ง OUT LAB"** (Claude's proposal, Owner did not object): allowed only while no result version is linked
  to that round; the sample returns to the task list as `Ready`.
- Audit: who marked, when; who cancelled, when.

### Matching
- When an imported PDF (any channel) is matched, candidates whose attempt is marked ส่ง OUT LAB are matched by
  **HN only** (leading zeros ignored).
- Link when exactly one candidate qualifies: HN equal, case non-historical/non-EQA, current round, attempt marked
  ส่ง OUT LAB, no open or released RESULT version in that round. Recorded as its own link mode (e.g.
  `AUTO_OUTSIDE_LAB`) with the evidence.
- If the HN also matches a not-marked sample cleanly (HN + Lab Number), or more than one marked sample, nothing is
  linked: the file goes to "ต้องจัดการ" with a reason.
- Unchanged: same bytes are one report; the file-name conflict acknowledgement stays; manual linking from
  "ต้องจัดการ" to a marked sample needs only HN to match.

### Gates (results of samples marked ส่ง OUT LAB)
Follow the existing Halos-confirmed pattern ([gates.ts:78-79](../../../packages/results/gates.ts#L78-L79)):
- Keep: RG-01, RG-02 (only when required values are missing), RG-03, RG-04 **with HN as the only required key**,
  RG-08, RG-10, RG-12, RG-13.
- Pass with code `OUTSIDE_LAB_RESULT`: RG-05, RG-06, RG-07, RG-09, RG-11 (as Halos does).
- The import preview skips `REPORT_RUN_REQUIRED` and `SEQUENCING_EVIDENCE_REQUIRED`
  ([completion.ts:27-33](../../../packages/results/completion.ts#L27-L33)) and any QC5/bench requirement in
  `reviewExternalForRelease`, so a matched file goes straight to "รออนุมัติผลและส่ง HIS".

### Status
- At "ส่ง HIS" (certification) the attempt moves to `Final` ("ออกผลแล้ว"), the same moment as other results.
  The attempt-state DB guards (migrations 117/220) must allow this only for a marked attempt with a released
  outside-lab version.

### Display and HIS
- No change expected: "ดูผลตรวจ" reads the release and parsed values whatever the source; the PDF served and sent
  to CFS is the outside lab's file as uploaded. Tests must prove it.

## Constraints
- DB rules (link-mode CHECKs and triggers from migration 100, attempt-state guards) are extended in a new
  migration, not bypassed in application code. Changing a CHECK may need the destructive-migration flag at deploy.
- Dev workflow per AGENTS.md: `npm run dev:verify` + focused `npm run dev:test -- <file>`; one preflight per batch.

## Tests (focused, before handoff)
- Mark from the case page and in a batch from the task list; ineligible rows (in a Batch, EQA, old round) refused
  per row; marked rows leave the task list; registry shows ส่ง OUT LAB; cancel returns them; cancel refused once a
  result is linked.
- Marked sample: PDF with different Lab Number, DOB, collection date → links by HN → "รออนุมัติผลและส่ง HIS"
  without Run/Sequencing/QC → ส่ง HIS → PDF in CFS, .res + .ok in RES; attempt `Final`; viewer data present;
  ส่ง HIS อีกครั้ง writes again.
- Not-marked sample with the same PDF: still unlinked (Lab Number required) — the guard is intact.
- HN matching two marked samples, or a marked and a clean not-marked one → "ต้องจัดการ", nothing linked.
- Marked sample without .pet → `ROUND_PET_EVIDENCE_REQUIRED` at send.

## Calls made by Claude (Owner to check)
- Only `Ready` (received, not in a Batch) samples can be marked.
- "ยกเลิกส่ง OUT LAB" exists and works only before a result is linked.
- Gates skipped = the Halos-confirmed set (includes RG-09 clinical and RG-11 fetal-sex disclosure).
- A PDF whose HN fits both a marked and a not-marked sample is held, not guessed.

## Left to the builder
Table/column and link-mode names, migration shape, the permission reused for marking, exact placement of the
buttons, wording of per-row refusal messages (to be shown to the Owner before finishing).
