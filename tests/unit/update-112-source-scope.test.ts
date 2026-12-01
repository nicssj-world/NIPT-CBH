import {it,expect} from 'vitest';
import {readdirSync,readFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const BASE='c237da440dd0e007b2a94bca6438c3dce5fdcc43';
it('installed baseline migration 157 has identical bytes and the post-baseline inventory is explicit',()=>{
 const p='db/migrations/157_admin_direct_system_settings.sql';
 const original=execFileSync('git',['show',BASE+':'+p]);
 expect(readFileSync(p)).toEqual(original);
 const latest=readdirSync('db/migrations').filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))>157).sort();
 // 161: owner decision 2026-11-01 (single APP_ADMIN) - only the acting-user role predicates of existing guards (see the file)
 // 162-175: owner-approved historical migration bridge (migration_* tables, original-identifier and result-release guards, allocator handover gate);
 // they wrap the CURRENT p6_release_eligible / p5_operational_release_guard definitions, so they must stay numbered after 161.
// 181-186 and 190: v1.1.3 (Worker Queue requests, read-only pg-boss overview, EQA classification with database no-HIS guards); 183 wraps the current p6_release_eligible.
// 196: controlled amendment may restore the physical BLANK at unused slot 40 without rewriting prior placement evidence.
// 197-200: PDF naming reads, inbound scan summary, internal report requests and the resulting runtime grants.
// 201-202: reviewed ParseError events and their scoped purge/tombstone; migration 202 remains a Production destructive-SQL approval gate.
// 203: saved pooling amount is part of the source for recorded transfer volumes.
// 204: Pooling ready-gate skips patient slots sent to a Re-xxx repeat.
// 205: Result release simplification: void from more states, hide a HALOS row (halos_row_dismissal).
 expect(latest).toEqual([
  '158_pdf_archive.sql',
  '159_pdf_archive_retry.sql',
  '160_pdf_archive_worker_recovery.sql',
  '161_app_admin_operator_authority.sql',
  '162_migration_sources_identifiers.sql',
  '163_migration_halos_run_lineage.sql',
  '164_migration_operational_binding.sql',
  '165_migration_result_release.sql',
  '166_migration_his_presence.sql',
  '167_migration_allocator_handover.sql',
  '168_migration_pet_archive_unknown_mtime.sql',
  '169_migration_review_provenance_lock.sql',
  '170_migration_execution_ward_mapping.sql',
  '171_migration_historical_attempt_source.sql',
  '172_migration_rerun_continuation.sql',
  '173_migration_allocator_safe_sequence_cast.sql',
  '174_migration_reserved_number_helper.sql',
  '175_migration_prepared_allocator_guard.sql',
  '176_migration_excel_allocator_source.sql',
  '177_migration_twin_attachment_repair.sql',
  '178_historical_reported_result.sql',
  '179_migration_doctor_registry.sql',
  '180_historical_doctors_in_registry.sql',
  '181_worker_queue_clear.sql',
  '182_pg_boss_readonly_overview.sql',
  '183_eqa_case_no_his.sql',
  '184_eqa_round1_local_receipt.sql',
  '185_eqa_release_guard.sql',
  '186_worker_queue_retry.sql',
  '187_his_issue_single_operator_resolution.sql',
  '188_specimen_rejection_evidence.sql',
  '189_specimen_rejection_evidence_grants.sql',
  '190_eqa_own_ln_halos_and_delete.sql',
  '191_eqa_basic_info_editable.sql',
  '192_single_person_workflow.sql',
  '193_eqa_delete_request_stage_rows.sql',
  '194_eqa_delete_access_logs.sql',
  '195_relibrary_prior_run_repair.sql',
  '196_slot40_mode_controlled_amendment.sql',
  '197_shared_pdf_name_worker_reads.sql',
  '198_inbound_scan_summary.sql',
  '199_internal_report_requests.sql',
  '200_result_workflow_runtime_grants.sql',
  '201_his_inbound_parse_error_review.sql',
  '202_his_inbound_parse_error_purge.sql',
  '203_pooling_amount_transfer_source.sql',
  '204_bench_ready_repeat_slots.sql',
  '205_result_release_simplification.sql',
  '206_his_inbound_purge_release.sql',
  '207_cancelled_unstarted_run_recovery.sql',
  '208_nhso_result_entry.sql',
  '209_his_present_results_shown.sql',
  '210_nhso_entry_for_reported_results.sql',
  '211_report_template_activation_single_person.sql',
  '212_signer_profile_self_verification.sql',
  '213_lab_paper_ready_every_lab_case.sql',
  '214_lab_storage_pairs_delete_checkout.sql',
  '215_lab_storage_box_number_reuse.sql',
  '216_report_batch_worker_grants.sql',
  '217_report_batch_worker_session_check.sql',
  '218_report_batch_worker_template_read.sql',
  '219_bench_ready_without_seq_cells.sql',
  '220_halos_report_evidence.sql',
  '221_app_user_initial_name.sql',
  '222_business_calendar_tat.sql',
  '223_printed_sample_id_twin_suffix_resync.sql',
  '224_cancelled_run_gives_number_back.sql',
  '225_release_run007_number.sql',
  '226_replace_released_result.sql',
  '227_s1_third_attempt_printed_id.sql',
  '228_historical_result_approved_date.sql',
  '229_abnormal_result_repeat_stage.sql',
  '230_repeat_order_undo.sql',
  '231_confirmatory_result.sql',
  '232_run_photo_ln_halos_range.sql',
  '233_worker_queue_resolution.sql',
  '234_lab_staff_certifier_equivalent.sql',
  '235_run_photo_ln_halos_ranges.sql',
  // 236-242: reagent stock (Owner 2026-12-01, port of Stock-BM): core ledger, photos, receiving, vendor evaluation, issue evidence,
  // manufacturer barcodes and the Supplier Bill import. Stock tables only; no clinical table or guard changes.
  '236_stock_core.sql',
  '237_stock_photos.sql',
  '238_stock_receiving.sql',
  '239_stock_vendor_evaluation.sql',
  '240_stock_vendor_issue_evidence.sql',
  '241_stock_barcodes.sql',
  '242_stock_supplier_bill.sql',
 ]);
 expect(readFileSync('db/migrations/159_pdf_archive_retry.sql','utf8')).not.toMatch(/CREATE FUNCTION|SECURITY DEFINER|GRANT EXECUTE/i);
});
it('offline installer requires one exact installed source and remains update-only',()=>{
 const src=readFileSync('tools/win-installer/build-setup.ts','utf8');
 expect(src).toContain('UPDATE_PACKAGE_BASE_REVISION_MISMATCH');
 expect(src).toContain('UPDATE_REQUIRES_PRODUCTION_PROFILE_AND_BASE_REVISION');
 const pkg=readFileSync('tools/win-installer/build-package.ts','utf8');
 expect(pkg).toContain('requires-installed-revision');
 expect(pkg).toContain('CLEAN_COMMITTED_SOURCE_REQUIRED');
 expect(existsSync('tools/win-installer/setup/NIPT-CBH-Setup.iss')).toBe(true);
 const profile=readFileSync('tools/win-installer/setup/NIPT-CBH-Setup.iss','utf8');
 expect(profile).toContain('NIPT-CBH-Update-');
});
