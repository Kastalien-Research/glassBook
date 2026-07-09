// Hand-authored Zod slice for the fact-checker notebook.
//
// Two sections:
//   1. Perplexity Sonar wire types — snake_case to match the API.
//   2. Fact-checker domain types — camelCase, our own contracts.
//
// Strict-by-default: no .strict() (would reject unknown fields and break on
// Sonar field additions), no .passthrough() (would silently accept anything).
// Zod's default — strip unknowns — gives us forward-compatibility on response
// parsing while still failing on type or required-field violations.
//
// This file is the source of truth for both:
//   - Sonar's `response_format.json_schema.schema` (via zod-to-json-schema on
//     SonarFactCheckResponseSchema).
//   - Cell-to-cell ESM contracts and audit-sidecar validation.

import { z } from 'zod';

// ============================================================================
// 1. Perplexity Sonar wire types
// ============================================================================

export const SonarModelSchema = z.enum([
  'sonar',
  'sonar-pro',
  'sonar-deep-research',
  'sonar-reasoning-pro',
]);
export type SonarModel = z.infer<typeof SonarModelSchema>;

export const SonarSearchModeSchema = z.enum(['web', 'academic', 'sec']);
export type SonarSearchMode = z.infer<typeof SonarSearchModeSchema>;

export const SonarSearchContextSizeSchema = z.enum(['low', 'medium', 'high']);
export type SonarSearchContextSize = z.infer<typeof SonarSearchContextSizeSchema>;

export const ChatMessageRoleSchema = z.enum(['system', 'user', 'assistant', 'tool']);
export type ChatMessageRole = z.infer<typeof ChatMessageRoleSchema>;

// We only ever send/receive plain string content. The API supports multimodal
// chunks; if we ever need them, expand here.
export const ChatMessageSchema = z.object({
  role: ChatMessageRoleSchema,
  content: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

// Sonar accepts a `response_format` discriminated on `type`. We only use
// `json_schema` mode, so this is the only branch we model.
export const SonarResponseFormatSchema = z.object({
  type: z.literal('json_schema'),
  json_schema: z.object({
    schema: z.record(z.unknown()),
    name: z.string().optional(),
    description: z.string().optional(),
    strict: z.boolean().optional(),
  }),
});
export type SonarResponseFormat = z.infer<typeof SonarResponseFormatSchema>;

// We only use search_context_size today; other fields (user_location, etc.)
// are deferred until needed.
export const SonarWebSearchOptionsSchema = z.object({
  search_context_size: SonarSearchContextSizeSchema.optional(),
});
export type SonarWebSearchOptions = z.infer<typeof SonarWebSearchOptionsSchema>;

// Minimal request body — only the fields we actually pass. New fields can be
// added as future overrides land (see Q13 in design.md).
export const SonarRequestBodySchema = z.object({
  model: SonarModelSchema,
  messages: z.array(ChatMessageSchema),
  response_format: SonarResponseFormatSchema.optional(),
  web_search_options: SonarWebSearchOptionsSchema.optional(),
  search_mode: SonarSearchModeSchema.optional(),
});
export type SonarRequestBody = z.infer<typeof SonarRequestBodySchema>;

// Per-result item in CompletionResponse.search_results[]. Side-channel of the
// structured message content; we join against it for title/snippet in
// Compose Verdict.
export const SonarSearchResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string().default(''),
  source: z.enum(['web', 'attachment']).default('web'),
  date: z.string().optional(),
  last_updated: z.string().optional(),
});
export type SonarSearchResult = z.infer<typeof SonarSearchResultSchema>;

export const SonarCostSchema = z.object({
  input_tokens_cost: z.number(),
  output_tokens_cost: z.number(),
  reasoning_tokens_cost: z.number().optional(),
  request_cost: z.number().optional(),
  citation_tokens_cost: z.number().optional(),
  search_queries_cost: z.number().optional(),
  total_cost: z.number(),
});
export type SonarCost = z.infer<typeof SonarCostSchema>;

export const SonarUsageSchema = z.object({
  prompt_tokens: z.number().int(),
  completion_tokens: z.number().int(),
  total_tokens: z.number().int(),
  search_context_size: z.string().optional(),
  citation_tokens: z.number().optional(),
  num_search_queries: z.number().optional(),
  reasoning_tokens: z.number().optional(),
  cost: SonarCostSchema,
});
export type SonarUsage = z.infer<typeof SonarUsageSchema>;

// A single completion choice. `message.content` is the JSON string of our
// structured response when response_format is json_schema. We drop `delta`
// (streaming-only) since we don't stream.
export const SonarChoiceSchema = z.object({
  index: z.number().int(),
  finish_reason: z.enum(['stop', 'length']).nullable().optional(),
  message: ChatMessageSchema,
});
export type SonarChoice = z.infer<typeof SonarChoiceSchema>;

// Top-level CompletionResponse — just the fields we read.
export const SonarCompletionResponseSchema = z.object({
  id: z.string(),
  model: z.string(),
  created: z.number().int(),
  object: z.string().default('chat.completion'),
  choices: z.array(SonarChoiceSchema),
  citations: z.array(z.string()).optional(),
  search_results: z.array(SonarSearchResultSchema).optional(),
  usage: SonarUsageSchema.optional(),
});
export type SonarCompletionResponse = z.infer<typeof SonarCompletionResponseSchema>;

// ============================================================================
// 2. Fact-checker domain types
// ============================================================================

// The structured response we ask Sonar to produce via response_format.
// This schema is the load-bearing contract for the Search cell — Sonar fills
// it in, Compose Verdict translates it into Verdict.
export const StanceSchema = z.enum(['supports', 'refutes']);
export type Stance = z.infer<typeof StanceSchema>;

export const ConfidenceSchema = z.enum(['high', 'medium', 'low', 'insufficient_evidence']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const SonarEvidenceItemSchema = z.object({
  url: z.string(),
  stance: StanceSchema,
  excerpt: z.string(),
});
export type SonarEvidenceItem = z.infer<typeof SonarEvidenceItemSchema>;

export const SonarFactCheckResponseSchema = z.object({
  supported: z.boolean(),
  confidence: ConfidenceSchema,
  summary: z.string(),
  evidence: z.array(SonarEvidenceItemSchema),
});
export type SonarFactCheckResponse = z.infer<typeof SonarFactCheckResponseSchema>;

// Invoker-side overrides. First cut: searchMode only (Q13 partial resolution).
// Other fields (recencyFilter, domainAllowlist, contextSize, model) are
// deferred until iteration 2.
export const SonarOverridesSchema = z.object({
  searchMode: SonarSearchModeSchema.optional(),
});
export type SonarOverrides = z.infer<typeof SonarOverridesSchema>;

export const ClaimSchema = z.object({
  text: z.string().min(1),
  overrides: SonarOverridesSchema.optional(),
});
export type Claim = z.infer<typeof ClaimSchema>;

// Final output types. Verdict is the structured JSON written to stdout by the
// Emit cell. Evidence joins SonarEvidenceItem with title/snippet from the
// SonarSearchResult of the same URL.
// `weight` is intentionally optional and unpopulated in iteration 1 — no
// weighting scheme is implemented yet. Compose Verdict omits the field; it
// becomes required in iteration 2 when a real scheme lands (see Q8 in
// design.md). Downstream consumers should treat missing weight as "no
// weighting available," not as "weight is zero."
export const EvidenceSchema = z.object({
  url: z.string(),
  title: z.string(),
  snippet: z.string(),
  stance: StanceSchema,
  weight: z.number().optional(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const ProvenanceSchema = z.object({
  sonarModel: z.string(),
  sonarRequestId: z.string().optional(),
  timestamp: z.string(), // ISO-8601
  sonarUsage: SonarUsageSchema,
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

// Verdict invariants (enforced in Compose Verdict, not by the schema itself):
//   inconclusive === true  ⟺  verdict === "inconclusive"  ⟺  score === -1
//   inconclusive === false ⇒   verdict ∈ {true, false}   ∧   score ∈ {0, 1, 2, 3}
//
// We could encode this with a Zod discriminated union, but the symmetrical
// shape is more ergonomic for downstream consumers that just want to filter
// on a single field. Compose Verdict is responsible for the invariant.
export const VerdictSchema = z.object({
  score: z.union([
    z.literal(-1),
    z.literal(0),
    z.literal(1),
    z.literal(2),
    z.literal(3),
  ]),
  verdict: z.union([z.boolean(), z.literal('inconclusive')]),
  inconclusive: z.boolean(),
  evidence: z.array(EvidenceSchema),
  provenance: ProvenanceSchema,
});
export type Verdict = z.infer<typeof VerdictSchema>;
