import { runPlanSubagent } from '../../../subagent.mjs';
import { makeError, ok, err, type Result } from '../../../types.mjs';
import { IntakePlanModelSchema, WebsetSpecSchema, type WebsetSpec } from '../schemas.mjs';
import {
  consumeRecruiterBudget,
  type RecruiterCell,
  type RecruiterSectionContext,
} from '../types.mjs';

/**
 * Intake: the runbook's only LLM-planned step. Translates the JobSpec into a Webset
 * definition. Placement is policy (design.md §3.1): hard requirements become criteria
 * (required — a refuted criterion claim later drops the candidate), wanted-but-optional
 * data becomes enrichments (a refuted enrichment claim corrects the cell).
 */

const SYSTEM = `You translate a job specification into an Exa Websets definition for sourcing candidates.

A Webset is created from:
- query: one natural-language sentence describing the people to find (role, seniority, industry, location). No boolean syntax.
- criteria (1-5): HARD REQUIREMENTS, each a single statement verifiable about a person from public web sources (e.g. "Has between 4 and 8 years of professional engineering experience", "Holds an active PE license in Texas", "Is based in the Dallas-Fort Worth area"). Every hard requirement in the job spec (years of experience, licenses/certifications, location, role) must land here. Do not spend criteria on nice-to-haves.
- enrichments (0-10): OPTIONAL-BUT-WANTED data columns to extract per candidate (e.g. current job title and employer as text, years of professional experience as number, licenses/certifications held as text). Include columns a recruiter needs to evaluate and contact the candidate; do not duplicate a criterion as an enrichment unless the extracted value itself is useful in the spreadsheet.

Each criterion and each enrichment description must stand alone: it is evaluated per-candidate with no other context.
Each criterion must express exactly ONE requirement. Never fuse independent requirements into a single criterion (no "X; also Y", no "X and does not Y") — split them; they are evaluated and enforced individually.`;

export interface IntakeOutput {
  readonly websetSpec: WebsetSpec;
  readonly cell: RecruiterCell;
}

export type PlanFn = typeof runPlanSubagent;

export async function runIntake(
  ctx: RecruiterSectionContext,
  planFn: PlanFn = runPlanSubagent,
): Promise<Result<IntakeOutput>> {
  const budget = consumeRecruiterBudget(ctx.state, 'intake');
  if (!budget.ok) return err(budget.error);

  const planR = await planFn({
    system: SYSTEM,
    prompt: `Job specification:\n${JSON.stringify(ctx.config.jobSpec, null, 2)}`,
    schema: IntakePlanModelSchema,
    schemaName: 'webset_plan',
    role: 'planner',
    meter: ctx.meter,
  });
  if (!planR.ok) return err(planR.error);

  const assembled = WebsetSpecSchema.safeParse({
    ...planR.value,
    count: ctx.config.count,
    entityType: 'person',
  });
  if (!assembled.success) {
    return err(
      makeError(
        'PlanningError',
        `intake produced an invalid webset definition: ${assembled.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      ),
    );
  }
  const websetSpec = assembled.data;

  await ctx.emitter.section(
    'Intake — Webset definition',
    [
      `Query: ${websetSpec.query}`,
      '',
      `Criteria (required, ${websetSpec.criteria.length}/5):`,
      ...websetSpec.criteria.map((c) => `- ${c.description}`),
      '',
      `Enrichments (wanted, ${websetSpec.enrichments.length}/10):`,
      ...websetSpec.enrichments.map((e) => `- ${e.description} (${e.format})`),
    ].join('\n'),
  );
  await ctx.emitter.evidence(
    'Intake — full definition',
    'json',
    JSON.stringify(websetSpec, null, 2),
  );

  const cell: RecruiterCell = {
    section: 'intake',
    input: { jobSpec: ctx.config.jobSpec, count: ctx.config.count },
    processing: { subagent: 'planner', schema: 'webset_plan' },
    output: { websetSpec },
  };
  return ok({ websetSpec, cell });
}
