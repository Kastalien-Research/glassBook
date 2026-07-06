import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type {
  CandidateReport,
  ClaimVerdict,
  RecruiterPlan,
  RunReport,
  WebsetsRejectedItem,
} from '@srcbook/shared';
import { cn } from '@/lib/utils';
import { Button } from '@srcbook/components/src/components/ui/button';
import { Input } from '@srcbook/components/src/components/ui/input';
import { Textarea } from '@srcbook/components/src/components/ui/textarea';
import { ChevronDown, ChevronRight, Download, Loader2, Plus, X } from 'lucide-react';
import {
  approveRecruiterRun,
  createSession,
  getRecruiterRunStatus,
  recruiterRunCsvUrl,
  type RecruiterRunStatusResponseType,
} from '@/lib/server';

const POLL_INTERVAL_MS = 2000;

const VERDICT_GLYPHS: Record<ClaimVerdict['verdict'], string> = {
  confirmed: '✓',
  refuted: '✗',
  unverifiable: '?',
  skipped: '—',
};

const VERDICT_CLASSES: Record<ClaimVerdict['verdict'], string> = {
  confirmed: 'text-sb-green-80',
  refuted: 'text-error',
  unverifiable: 'text-sb-yellow-80',
  skipped: 'text-tertiary-foreground',
};

const STATUS_BADGE_CLASSES: Record<CandidateReport['status'], string> = {
  verified: 'bg-sb-green-20 text-sb-green-80',
  'kept-flagged': 'bg-sb-yellow-20 text-sb-yellow-80',
  dropped: 'bg-error text-error-foreground',
};

export default function RecruiterRun() {
  const { runId } = useParams<{ runId: string }>();
  const [status, setStatus] = useState<RecruiterRunStatusResponseType | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!runId) return;

    let cancelled = false;
    let timer: number | undefined;

    async function poll(id: string) {
      try {
        const nextStatus = await getRecruiterRunStatus(id);
        if (cancelled) return;
        setStatus(nextStatus);
        setFetchError(null);
        if (nextStatus.state === 'running') {
          timer = window.setTimeout(() => poll(id), POLL_INTERVAL_MS);
        }
      } catch (error) {
        if (cancelled) return;
        console.error(error);
        setFetchError('Failed to load run status.');
      }
    }

    poll(runId);

    return () => {
      cancelled = true;
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    };
  }, [runId, retryKey]);

  if (!runId) {
    return <ErrorBanner message="Missing run id." />;
  }

  if (fetchError) {
    return <ErrorBanner message={fetchError} onRetry={() => setRetryKey((key) => key + 1)} />;
  }

  if (status === null) {
    return (
      <div className="flex items-center gap-2 text-tertiary-foreground">
        <Loader2 size={18} className="animate-spin" />
        <span>Loading run…</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-10">
      <div>
        <h4 className="h4 mb-1">Recruiter run</h4>
        <p className="text-sm text-tertiary-foreground font-mono">{status.runId}</p>
      </div>
      {status.state === 'running' && <RunningView status={status} />}
      {status.state === 'awaiting-approval' && (
        <PlanApprovalView
          status={status}
          runId={runId}
          onApproved={() => setRetryKey((key) => key + 1)}
        />
      )}
      {status.state === 'failed' && <FailedView status={status} />}
      {status.state === 'succeeded' && <SucceededView status={status} runId={runId} />}
    </div>
  );
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="bg-error text-error-foreground rounded-sm text-sm font-medium px-3 py-2 flex items-center justify-between">
      <p>{message}</p>
      {onRetry && (
        <button onClick={onRetry} className="underline">
          Try again
        </button>
      )}
    </div>
  );
}

function RunningView({ status }: { status: RecruiterRunStatusResponseType }) {
  const latest = status.latest;

  return (
    <div className="border rounded-md p-6 space-y-4">
      <div className="flex items-center gap-3">
        <Loader2 size={18} className="animate-spin text-run" />
        <span className="font-medium">Running</span>
        {latest && (
          <span className="px-1.5 py-1 text-[13px] bg-muted rounded-sm font-mono">
            {latest.phase}
          </span>
        )}
      </div>
      {latest ? (
        <div className="space-y-2 text-sm">
          <p>{latest.message}</p>
          <div className="flex gap-6 text-tertiary-foreground">
            {latest.itemsDiscovered !== undefined && (
              <span>{latest.itemsDiscovered} candidates discovered</span>
            )}
            {latest.claimsValidated !== undefined && latest.claimsTotal !== undefined && (
              <span>
                {latest.claimsValidated}/{latest.claimsTotal} claims validated
              </span>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm text-tertiary-foreground">Waiting for the first progress event…</p>
      )}
    </div>
  );
}

/**
 * The criteria-review checkpoint: the planned Webset definition, editable, with
 * nothing purchased yet. Approving spawns the execution phase (addendum D1).
 */
function PlanApprovalView({
  status,
  runId,
  onApproved,
}: {
  status: RecruiterRunStatusResponseType;
  runId: string;
  onApproved: () => void;
}) {
  const initial = status.plan;
  const [query, setQuery] = useState(initial?.query ?? '');
  const [criteria, setCriteria] = useState<string[]>(
    initial?.criteria.map((criterion) => criterion.description) ?? [],
  );
  const [enrichments, setEnrichments] = useState(initial?.enrichments ?? []);
  const [count, setCount] = useState(String(initial?.count ?? 25));
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!initial) {
    return (
      <ErrorBanner message="The run is awaiting approval but no plan was returned. Re-submit the form." />
    );
  }

  const trimmedCriteria = criteria.map((criterion) => criterion.trim()).filter(Boolean);
  const parsedCount = Number.parseInt(count, 10);
  const valid =
    query.trim().length > 0 &&
    trimmedCriteria.length >= 1 &&
    trimmedCriteria.length <= 5 &&
    Number.isFinite(parsedCount) &&
    parsedCount > 0;

  async function approve() {
    if (!valid || approving) return;
    const plan: RecruiterPlan = {
      query: query.trim(),
      criteria: trimmedCriteria.map((description) => ({ description })),
      enrichments: enrichments
        .map((enrichment) => ({ ...enrichment, description: enrichment.description.trim() }))
        .filter((enrichment) => enrichment.description.length > 0),
      count: parsedCount,
      entityType: 'person',
    };
    setApproving(true);
    setError(null);
    try {
      await approveRecruiterRun(runId, plan);
      onApproved();
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Approval failed');
      setApproving(false);
    }
  }

  return (
    <div className="border rounded-md p-6 space-y-5">
      <div className="space-y-1">
        <h5 className="font-medium">Review the search plan</h5>
        <p className="text-sm text-tertiary-foreground">
          Nothing has been purchased yet. Criteria are hard requirements — a candidate refuted on
          any of them is dropped, so make each one say exactly what you mean (equivalences
          included). Edit freely, then approve to start discovery.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Search query</span>
        <Textarea
          rows={2}
          value={query}
          disabled={approving}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">
          Criteria <span className="text-tertiary-foreground font-normal">(1–5, drop-gating)</span>
        </span>
        {criteria.map((criterion, index) => (
          <div key={index} className="flex items-start gap-2">
            <Textarea
              rows={2}
              value={criterion}
              disabled={approving}
              onChange={(e) =>
                setCriteria(criteria.map((value, i) => (i === index ? e.target.value : value)))
              }
            />
            <Button
              variant="icon"
              size="icon"
              disabled={approving || criteria.length <= 1}
              onClick={() => setCriteria(criteria.filter((_, i) => i !== index))}
              title="Remove criterion"
            >
              <X size={16} />
            </Button>
          </div>
        ))}
        <Button
          variant="secondary"
          className="self-start flex items-center gap-1.5"
          disabled={approving || criteria.length >= 5}
          onClick={() => setCriteria([...criteria, ''])}
        >
          <Plus size={16} />
          Add criterion
        </Button>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">
          Enrichments{' '}
          <span className="text-tertiary-foreground font-normal">
            (data columns; a refuted value corrects the cell, never drops)
          </span>
        </span>
        {enrichments.length === 0 && (
          <p className="text-sm text-tertiary-foreground">No enrichments planned.</p>
        )}
        {enrichments.map((enrichment, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input
              value={enrichment.description}
              disabled={approving}
              onChange={(e) =>
                setEnrichments(
                  enrichments.map((value, i) =>
                    i === index ? { ...value, description: e.target.value } : value,
                  ),
                )
              }
            />
            <span className="text-[13px] text-tertiary-foreground font-mono">
              {enrichment.format}
            </span>
            <Button
              variant="icon"
              size="icon"
              disabled={approving}
              onClick={() => setEnrichments(enrichments.filter((_, i) => i !== index))}
              title="Remove enrichment"
            >
              <X size={16} />
            </Button>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-1.5 max-w-48">
        <span className="text-sm font-medium">Target candidate count</span>
        <Input
          type="number"
          min={1}
          value={count}
          disabled={approving}
          onChange={(e) => setCount(e.target.value)}
        />
      </div>

      {error !== null && (
        <div className="bg-error text-error-foreground rounded-sm text-sm font-medium px-3 py-2">
          {error}
        </div>
      )}

      <Button className="flex items-center gap-2" disabled={!valid || approving} onClick={approve}>
        {approving ? (
          <>
            <Loader2 size={16} className="animate-spin" /> Starting discovery
          </>
        ) : (
          'Approve & run'
        )}
      </Button>
    </div>
  );
}

function FailedView({ status }: { status: RecruiterRunStatusResponseType }) {
  return (
    <div className="border border-error rounded-md p-6 space-y-3">
      <h5 className="font-medium text-error">Run failed</h5>
      {status.error ? (
        <p className="text-sm">
          <span className="font-mono font-medium">{status.error.tag}</span>
          {': '}
          {status.error.message}
        </p>
      ) : (
        <p className="text-sm">No error details were reported.</p>
      )}
      {status.websetId && (
        <p className="text-sm text-tertiary-foreground">
          Webset <span className="font-mono">{status.websetId}</span> was created before the failure
          — the run is resumable from it.
        </p>
      )}
    </div>
  );
}

function SucceededView({
  status,
  runId,
}: {
  status: RecruiterRunStatusResponseType;
  runId: string;
}) {
  const navigate = useNavigate();
  const [openingNotebook, setOpeningNotebook] = useState(false);
  const report = status.report;

  async function openAuditNotebook(notebookDir: string) {
    setOpeningNotebook(true);
    try {
      const { result: session } = await createSession({ path: notebookDir });
      navigate(`/srcbooks/${session.id}`);
    } catch (error) {
      console.error(error);
      setOpeningNotebook(false);
    }
  }

  if (!report) {
    return (
      <p className="text-sm text-tertiary-foreground">
        The run succeeded but no report was returned.
      </p>
    );
  }

  const shortfall =
    report.requestedCount !== undefined && report.discovered < report.requestedCount;

  return (
    <div className="space-y-6">
      {shortfall && (
        <div className="bg-sb-yellow-20 text-sb-yellow-80 rounded-sm text-sm font-medium px-3 py-2">
          Discovery shortfall: found {report.discovered} of {report.requestedCount} requested
          candidates. Consider loosening the criteria and re-running.
        </div>
      )}
      <FunnelSection report={report} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <TotalsLine report={report} />
        <div className="flex items-center gap-2">
          <a href={recruiterRunCsvUrl(runId)} download>
            <Button variant="secondary" className="flex items-center gap-1.5">
              <Download size={16} />
              Download CSV
            </Button>
          </a>
          <Button
            disabled={!status.notebookDir || openingNotebook}
            onClick={() => status.notebookDir && openAuditNotebook(status.notebookDir)}
            className="flex items-center gap-1.5"
          >
            {openingNotebook && <Loader2 size={16} className="animate-spin" />}
            Open audit notebook
          </Button>
        </div>
      </div>

      <CandidateTable candidates={report.candidates} />

      <DroppedSection dropped={report.dropped} />
      <WebsetsRejectedSection rejected={report.websetsRejected} />
    </div>
  );
}

/**
 * The discovery funnel: how many profiles Websets analyzed vs delivered, and the
 * pass rate of each criterion — which one is the recall killer on a thin niche.
 */
function FunnelSection({ report }: { report: RunReport }) {
  const funnel = report.funnel;

  if (!funnel) {
    return null;
  }

  return (
    <div className="border rounded-md p-4 space-y-2 text-sm">
      <p className="font-medium">
        Discovery funnel: analyzed {funnel.analyzed} profiles → delivered {report.discovered}
      </p>
      {funnel.criteria.length > 0 && (
        <ul className="space-y-1">
          {funnel.criteria.map((criterion) => (
            <li key={criterion.description} className="flex items-baseline gap-3">
              <span className="w-14 shrink-0 text-right font-mono">
                {criterion.successRate.toFixed(1)}%
              </span>
              <span className="text-tertiary-foreground">{criterion.description}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TotalsLine({ report }: { report: RunReport }) {
  const { totals } = report;

  return (
    <p className="text-sm">
      <span className="font-medium">{totals.verified} verified</span>
      {' · '}
      <span>{totals.flagged} flagged</span>
      {' · '}
      <span>{totals.dropped} dropped</span>
      {' · '}
      <span>{totals.websetsRejected} websets-rejected</span>
      {' · '}
      <span className="text-tertiary-foreground">
        {/* Sum spans the validator swap: old reports carry only Sonar spend, new ones only Exa. */}
        Validation cost ${((totals.exaCostUsd ?? 0) + totals.sonarCostUsd).toFixed(2)}
      </span>
    </p>
  );
}

function StatusBadge({ status }: { status: CandidateReport['status'] }) {
  return (
    <span
      className={cn(
        'px-1.5 py-1 text-[13px] rounded-sm whitespace-nowrap',
        STATUS_BADGE_CLASSES[status],
      )}
    >
      {status}
    </span>
  );
}

function VerdictGlyphs({ verdicts }: { verdicts: ClaimVerdict[] }) {
  return (
    <span className="font-mono">
      {verdicts.map((verdict) => (
        <span
          key={verdict.claimId}
          title={`${verdict.claimId}: ${verdict.verdict}`}
          className={VERDICT_CLASSES[verdict.verdict]}
        >
          {VERDICT_GLYPHS[verdict.verdict]}
        </span>
      ))}
    </span>
  );
}

function CandidateTable({ candidates }: { candidates: CandidateReport[] }) {
  if (candidates.length === 0) {
    return <p className="text-sm text-tertiary-foreground">No candidates in the report.</p>;
  }

  return (
    <div className="border rounded-md overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-tertiary-foreground">
            <th className="w-8 px-3 py-2" />
            <th className="px-3 py-2 font-medium">Candidate</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Claims</th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((candidate) => (
            <CandidateRow key={candidate.candidate.itemId} report={candidate} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CandidateRow({ report }: { report: CandidateReport }) {
  const [expanded, setExpanded] = useState(false);
  const { candidate } = report;

  return (
    <>
      <tr
        className="border-b last:border-b-0 hover:bg-muted cursor-pointer"
        onClick={() => setExpanded((value) => !value)}
      >
        <td className="px-3 py-2 text-tertiary-foreground">
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </td>
        <td className="px-3 py-2">
          <a
            href={candidate.url}
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-foreground"
            onClick={(e) => e.stopPropagation()}
          >
            {candidate.name}
          </a>
        </td>
        <td className="px-3 py-2">
          <StatusBadge status={report.status} />
        </td>
        <td className="px-3 py-2">
          {report.validationSkipped ? (
            <span className="text-tertiary-foreground">validation skipped</span>
          ) : (
            <VerdictGlyphs verdicts={report.verdicts} />
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="border-b last:border-b-0">
          <td colSpan={4} className="px-3 py-3 bg-muted/50">
            <VerdictDetails verdicts={report.verdicts} />
          </td>
        </tr>
      )}
    </>
  );
}

function VerdictDetails({ verdicts }: { verdicts: ClaimVerdict[] }) {
  if (verdicts.length === 0) {
    return <p className="text-tertiary-foreground">No claim verdicts recorded.</p>;
  }

  return (
    <ul className="space-y-3">
      {verdicts.map((verdict) => (
        <li key={verdict.claimId} className="space-y-1">
          <p>
            <span className={cn('font-mono mr-2', VERDICT_CLASSES[verdict.verdict])}>
              {VERDICT_GLYPHS[verdict.verdict]}
            </span>
            <span className="font-medium">{verdict.verdict}</span>
            <span className="text-tertiary-foreground font-mono ml-2">{verdict.claimId}</span>
          </p>
          <p>{verdict.summary}</p>
          {verdict.evidence.length > 0 && (
            <ul className="pl-6 space-y-0.5 text-tertiary-foreground">
              {verdict.evidence.map((evidence) => (
                <li key={`${verdict.claimId}-${evidence.url}`}>
                  <span className="font-mono mr-1.5">
                    {evidence.stance === 'supports' ? '+' : '−'}
                  </span>
                  <a
                    href={evidence.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:text-foreground break-all"
                  >
                    {evidence.url}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function DroppedSection({ dropped }: { dropped: CandidateReport[] }) {
  if (dropped.length === 0) {
    return null;
  }

  return (
    <details className="border rounded-md">
      <summary className="px-4 py-3 cursor-pointer text-sm font-medium">
        Dropped candidates ({dropped.length})
      </summary>
      <div className="px-4 pb-4 space-y-4 text-sm">
        {dropped.map((report) => (
          <div key={report.candidate.itemId} className="space-y-1 border-t pt-3">
            <p className="flex items-center gap-2">
              <a
                href={report.candidate.url}
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-foreground font-medium"
              >
                {report.candidate.name}
              </a>
              <StatusBadge status={report.status} />
            </p>
            <RefutingEvidence verdicts={report.verdicts} />
          </div>
        ))}
      </div>
    </details>
  );
}

function RefutingEvidence({ verdicts }: { verdicts: ClaimVerdict[] }) {
  const refuted = verdicts.filter((verdict) => verdict.verdict === 'refuted');

  if (refuted.length === 0) {
    return <p className="text-tertiary-foreground">No refuting evidence recorded.</p>;
  }

  return (
    <ul className="space-y-1">
      {refuted.map((verdict) => (
        <li key={verdict.claimId}>
          <p>{verdict.summary}</p>
          <ul className="pl-6 text-tertiary-foreground">
            {verdict.evidence
              .filter((evidence) => evidence.stance === 'refutes')
              .map((evidence) => (
                <li key={`${verdict.claimId}-${evidence.url}`}>
                  <a
                    href={evidence.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:text-foreground break-all"
                  >
                    {evidence.url}
                  </a>
                  {evidence.excerpt && <span className="ml-1.5">— {evidence.excerpt}</span>}
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function WebsetsRejectedSection({ rejected }: { rejected: WebsetsRejectedItem[] }) {
  if (rejected.length === 0) {
    return null;
  }

  return (
    <details className="border rounded-md">
      <summary className="px-4 py-3 cursor-pointer text-sm font-medium">
        Rejected by Websets ({rejected.length})
      </summary>
      <div className="px-4 pb-4 space-y-3 text-sm">
        {rejected.map((item) => (
          <div key={item.itemId} className="space-y-1 border-t pt-3">
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="underline hover:text-foreground font-medium"
            >
              {item.name}
            </a>
            <p className="text-tertiary-foreground">{item.reasoning}</p>
          </div>
        ))}
      </div>
    </details>
  );
}
