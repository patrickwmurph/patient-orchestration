/**
 * Classification of engine hold codes for readiness and KPI reporting (D20). Pure. The engine's
 * holds and gates are unchanged; this only says which open holds belong to administrative
 * readiness, which to clinical clearance, and which match the profile's "PA or required
 * documents unresolved" definition.
 *
 * Administrative readiness (Northpoint): identity resolved, coverage verified, required
 * administrative evidence adequate (D20-A: all applicable criteria supported), PA approved when
 * required. Clinical clearance is separate and never an administrative blocker.
 */
export type BlockerCategory = 'identity' | 'coverage' | 'plan' | 'documentation' | 'criteria' | 'pa' | 'clinical' | 'other';

export function blockerCategory(code: string): BlockerCategory {
  if (code.startsWith('IDENTITY_')) return 'identity';
  if (code.startsWith('COVERAGE_')) return 'coverage';
  if (code === 'PLAN_UNKNOWN') return 'plan';
  if (code.startsWith('EVIDENCE_INSUFFICIENT:')) return 'documentation';
  if (code.startsWith('CRITERIA_NOT_MET:')) return 'criteria';
  if (code === 'PA_PENDING' || code === 'PA_DENIED') return 'pa';
  if (code === 'CLINICAL_REVIEW_PENDING' || code === 'CLINICAL_HOLD') return 'clinical';
  return 'other';
}

/** Clinical-clearance holds: excluded from administrative readiness (shown as scheduling blockers). */
export const isClinicalBlocker = (code: string) => blockerCategory(code) === 'clinical';
/** Holds that block administrative readiness. Unknown codes are conservatively administrative. */
export const isAdministrativeBlocker = (code: string) => !isClinicalBlocker(code);
/** "Required PA unresolved" (D20-E): PA required and pending, or denied. */
export const isPaUnresolvedBlocker = (code: string) => blockerCategory(code) === 'pa';
/** "Required documentation unresolved" (D20-E): missing or conflicting required evidence. */
export const isDocumentationBlocker = (code: string) => blockerCategory(code) === 'documentation';

export const adminBlockersOf = (codes: string[]) => codes.filter(isAdministrativeBlocker).sort();
