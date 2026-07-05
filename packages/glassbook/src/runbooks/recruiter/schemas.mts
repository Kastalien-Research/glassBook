import z from 'zod';

/**
 * Pipeline-internal shapes for the recruiter runbook. Report-facing shapes
 * (JobSpec, CandidateItem, ClaimVerdict, RunReport, …) live in @srcbook/shared.
 * See specs/recruiter-runbook/design.md §4.
 */

const CriterionSpecSchema = z.object({
  description: z.string().min(1),
});

const EnrichmentSpecSchema = z.object({
  description: z.string().min(1),
  format: z.enum(['text', 'number', 'date', 'url', 'email', 'phone', 'options']),
  options: z.array(z.string()).optional(),
});

/**
 * What the intake planner produces from a JobSpec. Criteria are REQUIRED (a refuted
 * criterion disqualifies a candidate); enrichments are optional-but-wanted data
 * columns. The 5/10 bounds are Websets API limits, enforced here so a planner
 * overrun fails at the schema, not at the API.
 */
export const IntakePlanSchema = z.object({
  query: z.string().min(1),
  criteria: z.array(CriterionSpecSchema).min(1).max(5),
  enrichments: z.array(EnrichmentSpecSchema).max(10),
});

export type IntakePlan = z.infer<typeof IntakePlanSchema>;

/** The full Webset definition: the intake plan plus run-level parameters. */
export const WebsetSpecSchema = IntakePlanSchema.extend({
  count: z.number().int().positive(),
  entityType: z.literal('person'),
});

export type WebsetSpec = z.infer<typeof WebsetSpecSchema>;

/**
 * A single verifiable statement derived from one Webset cell. `source.kind` drives
 * the reduction policy: a refuted criterion claim drops the candidate; a refuted
 * enrichment claim corrects the cell and keeps the row.
 */
export const CandidateClaimSchema = z.object({
  candidateId: z.string(),
  claimId: z.string(),
  text: z.string().min(1),
  source: z.object({
    kind: z.enum(['criterion', 'enrichment']),
    ref: z.string(),
  }),
  websetsReferences: z.array(z.string()),
});

export type CandidateClaim = z.infer<typeof CandidateClaimSchema>;
