import z from 'zod';

/**
 * Shared shapes for the recruiter runbook (the pre-templated Websets → validation
 * pipeline). These cross the web ↔ api ↔ CLI boundary: the web form fills a JobSpec,
 * the CLI emits progress events and the final RunReport, and the api relays both.
 * Pipeline-internal shapes (WebsetSpec, CandidateClaim) live in
 * `@kastalien-research/glassbook`. See specs/recruiter-runbook/design.md §4.
 */

export const JobSpecSchema = z.object({
  jobTitle: z.string().min(1, 'jobTitle is required'),
  jobDescription: z.string().min(1, 'jobDescription is required'),
  compensationRange: z.string().optional(),
  location: z.string().optional(),
  yearsOfExperience: z.string().optional(),
  requiredCredentials: z.array(z.string()).default([]),
  idealCandidate: z.string().optional(),
  additionalContext: z.string().optional(),
});

export type JobSpec = z.infer<typeof JobSpecSchema>;

/** A source reference as returned on Websets evaluations and enrichment results. */
export const WebsetReferenceSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
  snippet: z.string().nullable(),
});

export type WebsetReference = z.infer<typeof WebsetReferenceSchema>;

/**
 * Websets' own verdict on one criterion for one item. `satisfied` is three-valued
 * (exa-js WebsetItemEvaluationSatisfied): any 'no' makes the item websets-rejected;
 * 'unclear' proceeds to validation.
 */
export const CriterionEvaluationSchema = z.object({
  criterion: z.string(),
  satisfied: z.enum(['yes', 'no', 'unclear']),
  reasoning: z.string(),
  references: z.array(WebsetReferenceSchema),
});

export type CriterionEvaluation = z.infer<typeof CriterionEvaluationSchema>;

/**
 * One enrichment result on one item. Raw items carry only the enrichmentId; the
 * description is joined from the webset's enrichment list at parse time.
 */
export const CandidateEnrichmentSchema = z.object({
  enrichmentId: z.string(),
  description: z.string(),
  format: z.string(),
  values: z.array(z.string()).nullable(),
  reasoning: z.string().nullable(),
  references: z.array(WebsetReferenceSchema),
});

export type CandidateEnrichment = z.infer<typeof CandidateEnrichmentSchema>;

/** A parsed Webset item: the local-store record validation operates on. */
export const CandidateItemSchema = z.object({
  itemId: z.string(),
  name: z.string().min(1),
  url: z.string().min(1),
  properties: z.record(z.unknown()),
  criteria: z.array(CriterionEvaluationSchema),
  enrichments: z.array(CandidateEnrichmentSchema),
});

export type CandidateItem = z.infer<typeof CandidateItemSchema>;

export const ClaimEvidenceSchema = z.object({
  url: z.string(),
  stance: z.enum(['supports', 'refutes']),
  excerpt: z.string(),
});

export type ClaimEvidence = z.infer<typeof ClaimEvidenceSchema>;

/**
 * The independent validator's verdict on one claim. `independentEvidence` is false
 * when every evidence URL was already cited by Websets for this claim — such
 * refutations are downgraded to 'unverifiable' by the reducer (filter-only invariant).
 *
 * `validator` is the identity stamp the resume filter matches against: a verdict
 * is settled only if its stamp is the current validator's (s3-exa-validation
 * design.md §5). `sonar` is the legacy pre-D4 stamp, kept so old sidecars parse;
 * sonar-stamped verdicts deliberately re-enter the queue on post-D4 resumes.
 */
export const ClaimVerdictSchema = z.object({
  claimId: z.string(),
  verdict: z.enum(['confirmed', 'refuted', 'unverifiable', 'skipped']),
  summary: z.string(),
  evidence: z.array(ClaimEvidenceSchema),
  independentEvidence: z.boolean(),
  validator: z
    .object({
      name: z.string(),
      model: z.string(),
      /** What this one call cost (USD), when the channel prices per call. */
      costUsd: z.number().nonnegative().optional(),
    })
    .optional(),
  sonar: z.object({ model: z.string(), usage: z.unknown() }).optional(),
});

export type ClaimVerdict = z.infer<typeof ClaimVerdictSchema>;

export const CandidateReportSchema = z.object({
  candidate: CandidateItemSchema,
  status: z.enum(['verified', 'kept-flagged', 'dropped']),
  verdicts: z.array(ClaimVerdictSchema),
  validationSkipped: z.boolean(),
});

export type CandidateReport = z.infer<typeof CandidateReportSchema>;

/** An item Websets itself rejected (a criterion evaluated 'no'); never validated. */
export const WebsetsRejectedItemSchema = z.object({
  itemId: z.string(),
  name: z.string(),
  url: z.string(),
  reasoning: z.string(),
});

export type WebsetsRejectedItem = z.infer<typeof WebsetsRejectedItemSchema>;

/**
 * Discovery funnel diagnostics aggregated over the webset's searches: how many
 * profiles Websets analyzed and what fraction passed each criterion (successRate
 * is 0–100, pooled across searches weighted by analyzed count). The gap between
 * `analyzed` and `discovered` is the thin-niche story — which criterion is the
 * recall killer when a run comes up short.
 */
export const FunnelDiagnosticsSchema = z.object({
  analyzed: z.number().int().nonnegative(),
  criteria: z.array(
    z.object({
      description: z.string(),
      successRate: z.number().min(0).max(100),
    }),
  ),
});

export type FunnelDiagnostics = z.infer<typeof FunnelDiagnosticsSchema>;

export const RunReportSchema = z.object({
  jobSpec: JobSpecSchema,
  websetId: z.string(),
  /** Local path of the audit notebook, so the results page can open it. */
  notebookDir: z.string().optional(),
  /** Target candidate count the run was asked for; surfaces discovery shortfall. */
  requestedCount: z.number().int().positive().optional(),
  /** Discovery funnel over the webset's searches; absent on pre-S3 reports. */
  funnel: FunnelDiagnosticsSchema.optional(),
  discovered: z.number().int().nonnegative(),
  candidates: z.array(CandidateReportSchema),
  dropped: z.array(CandidateReportSchema),
  websetsRejected: z.array(WebsetsRejectedItemSchema),
  totals: z.object({
    verified: z.number().int().nonnegative(),
    flagged: z.number().int().nonnegative(),
    dropped: z.number().int().nonnegative(),
    websetsRejected: z.number().int().nonnegative(),
    /** Legacy Sonar spend; 0 on post-D4 runs, kept so old reports parse. */
    sonarCostUsd: z.number().nonnegative(),
    /** Exa validation spend; absent on pre-D4 reports. */
    exaCostUsd: z.number().nonnegative().optional(),
  }),
});

export type RunReport = z.infer<typeof RunReportSchema>;

export const RecruiterPhaseSchema = z.enum([
  'intake',
  'websetCreate',
  'websetCollect',
  'validate',
  'report',
]);

export type RecruiterPhase = z.infer<typeof RecruiterPhaseSchema>;

/** One NDJSON line on the CLI's stdout under --progress ndjson. */
export const RecruiterProgressEventSchema = z.object({
  phase: RecruiterPhaseSchema,
  message: z.string(),
  /** Present once a Webset exists, so a failed run stays resumable (--webset). */
  websetId: z.string().optional(),
  itemsDiscovered: z.number().int().nonnegative().optional(),
  claimsValidated: z.number().int().nonnegative().optional(),
  claimsTotal: z.number().int().nonnegative().optional(),
});

export type RecruiterProgressEvent = z.infer<typeof RecruiterProgressEventSchema>;

/**
 * The planned Webset definition crossing the web ↔ api ↔ CLI boundary at the
 * criteria-review checkpoint (addendum D1): `--plan-only` writes it, a human
 * approves/edits it, `--plan` executes it. Bounds are Websets API limits.
 * @kastalien-research/glassbook's WebsetSpecSchema is this schema — keep in sync.
 */
export const RecruiterPlanSchema = z.object({
  query: z.string().min(1),
  criteria: z
    .array(z.object({ description: z.string().min(1) }))
    .min(1)
    .max(5),
  enrichments: z
    .array(
      z.object({
        description: z.string().min(1),
        format: z.enum(['text', 'number', 'date', 'url', 'email', 'phone', 'options']),
        options: z.array(z.string()).optional(),
      }),
    )
    .max(10),
  count: z.number().int().positive(),
  entityType: z.literal('person'),
});

export type RecruiterPlan = z.infer<typeof RecruiterPlanSchema>;

/** What GET /api/recruiter/runs/:runId returns while the web app polls. */
export const RecruiterRunStatusSchema = z.object({
  runId: z.string(),
  state: z.enum(['running', 'awaiting-approval', 'succeeded', 'failed']),
  websetId: z.string().optional(),
  latest: RecruiterProgressEventSchema.optional(),
  notebookDir: z.string().optional(),
  /** Present in 'awaiting-approval': the plan awaiting human review. */
  plan: RecruiterPlanSchema.optional(),
  error: z.object({ tag: z.string(), message: z.string() }).optional(),
});

export type RecruiterRunStatus = z.infer<typeof RecruiterRunStatusSchema>;
