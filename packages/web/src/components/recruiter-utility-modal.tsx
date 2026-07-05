import { useState } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useNavigate } from 'react-router-dom';
import type { JobSpec } from '@srcbook/shared';
import { cn } from '@/lib/utils';
import { Button } from '@srcbook/components/src/components/ui/button';
import { Input } from '@srcbook/components/src/components/ui/input';
import { Textarea } from '@srcbook/components/src/components/ui/textarea';
import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@srcbook/components/src/components/ui/dialog';
import { createRecruiterRun } from '@/lib/server';

const DEFAULT_CANDIDATE_COUNT = 25;

type FieldErrorsType = {
  jobTitle?: string;
  jobDescription?: string;
};

function parseCredentials(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((credential) => credential.trim())
    .filter((credential) => credential.length > 0);
}

export default function RecruiterUtilityModal({
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const navigate = useNavigate();

  const [jobTitle, setJobTitle] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [compensationRange, setCompensationRange] = useState('');
  const [location, setLocation] = useState('');
  const [yearsOfExperience, setYearsOfExperience] = useState('');
  const [requiredCredentials, setRequiredCredentials] = useState('');
  const [idealCandidate, setIdealCandidate] = useState('');
  const [additionalContext, setAdditionalContext] = useState('');
  const [count, setCount] = useState(String(DEFAULT_CANDIDATE_COUNT));

  const [status, setStatus] = useState<'idle' | 'loading'>('idle');
  const [fieldErrors, setFieldErrors] = useState<FieldErrorsType>({});
  const [apiError, setApiError] = useState<string | null>(null);

  useHotkeys(
    'mod+enter',
    () => {
      if (!open) return;
      submit();
    },
    { enableOnFormTags: ['input', 'textarea'] },
  );

  const submit = async () => {
    if (status === 'loading') {
      return;
    }

    const errors: FieldErrorsType = {};
    if (!jobTitle.trim()) {
      errors.jobTitle = 'Job title is required';
    }
    if (!jobDescription.trim()) {
      errors.jobDescription = 'Job description is required';
    }
    setFieldErrors(errors);
    if (errors.jobTitle || errors.jobDescription) {
      return;
    }

    const jobSpec: JobSpec = {
      jobTitle: jobTitle.trim(),
      jobDescription: jobDescription.trim(),
      requiredCredentials: parseCredentials(requiredCredentials),
      ...(compensationRange.trim() ? { compensationRange: compensationRange.trim() } : {}),
      ...(location.trim() ? { location: location.trim() } : {}),
      ...(yearsOfExperience.trim() ? { yearsOfExperience: yearsOfExperience.trim() } : {}),
      ...(idealCandidate.trim() ? { idealCandidate: idealCandidate.trim() } : {}),
      ...(additionalContext.trim() ? { additionalContext: additionalContext.trim() } : {}),
    };

    const parsedCount = Number.parseInt(count, 10);
    const candidateCount =
      Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : DEFAULT_CANDIDATE_COUNT;

    setApiError(null);
    setStatus('loading');

    try {
      // The UI flow always goes through the criteria-review checkpoint: no
      // discovery credits are spent before a human has seen the criteria.
      const { runId } = await createRecruiterRun({
        jobSpec,
        count: candidateCount,
        planOnly: true,
      });
      navigate(`/recruiter/runs/${runId}`);
    } catch (error) {
      console.error(error);
      setStatus('idle');
      setApiError(error instanceof Error ? error.message : 'Something went wrong');
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className={cn('flex flex-col w-[800px] max-h-[85vh] overflow-y-auto')}>
        <DialogHeader>
          <DialogTitle>Recruiter Utility</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Field label="Job title" required error={fieldErrors.jobTitle}>
            <Input
              placeholder="Staff Software Engineer"
              value={jobTitle}
              disabled={status === 'loading'}
              onChange={(e) => setJobTitle(e.target.value)}
            />
          </Field>
          <Field label="Job description" required error={fieldErrors.jobDescription}>
            <Textarea
              placeholder="Describe the role, responsibilities, and requirements..."
              rows={5}
              value={jobDescription}
              disabled={status === 'loading'}
              onChange={(e) => setJobDescription(e.target.value)}
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Compensation range">
              <Input
                placeholder="$180k–$240k + equity"
                value={compensationRange}
                disabled={status === 'loading'}
                onChange={(e) => setCompensationRange(e.target.value)}
              />
            </Field>
            <Field label="Location">
              <Input
                placeholder="Remote (US) or NYC"
                value={location}
                disabled={status === 'loading'}
                onChange={(e) => setLocation(e.target.value)}
              />
            </Field>
            <Field label="Years of experience">
              <Input
                placeholder="5+"
                value={yearsOfExperience}
                disabled={status === 'loading'}
                onChange={(e) => setYearsOfExperience(e.target.value)}
              />
            </Field>
            <Field label="Target candidate count">
              <Input
                type="number"
                min={1}
                value={count}
                disabled={status === 'loading'}
                onChange={(e) => setCount(e.target.value)}
              />
            </Field>
          </div>
          <Field label="Required credentials" hint="One per line, or comma-separated">
            <Textarea
              placeholder={'AWS Solutions Architect\nCPA license'}
              rows={3}
              value={requiredCredentials}
              disabled={status === 'loading'}
              onChange={(e) => setRequiredCredentials(e.target.value)}
            />
          </Field>
          <Field label="Ideal candidate">
            <Textarea
              placeholder="Describe what an ideal candidate looks like..."
              rows={3}
              value={idealCandidate}
              disabled={status === 'loading'}
              onChange={(e) => setIdealCandidate(e.target.value)}
            />
          </Field>
          <Field label="Additional context">
            <Textarea
              placeholder="Anything else the search should account for..."
              rows={3}
              value={additionalContext}
              disabled={status === 'loading'}
              onChange={(e) => setAdditionalContext(e.target.value)}
            />
          </Field>

          {apiError !== null && (
            <div className="bg-error text-error-foreground rounded-sm text-sm font-medium px-3 py-2">
              {apiError}
            </div>
          )}

          <Button
            className="self-end flex items-center gap-2"
            disabled={status === 'loading'}
            onClick={submit}
          >
            {status === 'loading' ? (
              <>
                <Loader2 size={20} className="animate-spin" /> <p>Starting run</p>
              </>
            ) : (
              <p>Start run</p>
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  required,
  hint,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">
        {label}
        {required && <span className="text-error"> *</span>}
      </span>
      {children}
      {hint && !error && <span className="text-[13px] text-tertiary-foreground">{hint}</span>}
      {error && <span className="text-[13px] text-error font-medium">{error}</span>}
    </label>
  );
}
