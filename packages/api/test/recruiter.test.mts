import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import Path from 'node:path';
import { PassThrough } from 'node:stream';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunReport } from '@srcbook/shared';
import { createRecruiterRouter, type RecruiterChild } from '../server/recruiter.mjs';

class FakeChild extends EventEmitter implements RecruiterChild {
  stdout = new PassThrough();
  stderr = new PassThrough();
}

function makeRunReport(websetId = 'ws_123'): RunReport {
  return {
    jobSpec: {
      jobTitle: 'Staff Engineer',
      jobDescription: 'Build the recruiter pipeline',
      requiredCredentials: [],
    },
    websetId,
    notebookDir: '/tmp/fake-notebook-dir',
    discovered: 0,
    candidates: [],
    dropped: [],
    websetsRejected: [],
    totals: { verified: 0, flagged: 0, dropped: 0, websetsRejected: 0, sonarCostUsd: 0 },
  };
}

const validBody = {
  jobSpec: { jobTitle: 'Staff Engineer', jobDescription: 'Build the recruiter pipeline' },
};

function makePlan() {
  return {
    query: 'substation engineers near Knoxville',
    criteria: [{ description: 'Holds an active PE license' }],
    enrichments: [{ description: 'Current job title and employer', format: 'text' }],
    count: 25,
    entityType: 'person',
  };
}

describe('recruiter routes', () => {
  let runsDir: string;
  let children: FakeChild[];
  let spawnedArgs: string[][];
  let server: http.Server;
  let baseUrl: string;

  function spawnCli(args: string[]): RecruiterChild {
    const child = new FakeChild();
    children.push(child);
    spawnedArgs.push(args);
    return child;
  }

  beforeEach(async () => {
    runsDir = fs.mkdtempSync(Path.join(os.tmpdir(), 'recruiter-test-'));
    children = [];
    spawnedArgs = [];

    const app = express();
    app.use(express.json());
    app.use('/api/recruiter', createRecruiterRouter({ spawnCli, runsDir }));

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('expected server to listen on a TCP port');
    }
    baseUrl = `http://127.0.0.1:${address.port}/api/recruiter`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    fs.rmSync(runsDir, { recursive: true, force: true });
  });

  async function startRun(body: unknown = validBody): Promise<string> {
    const response = await fetch(`${baseUrl}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    const { runId } = (await response.json()) as { runId: string };
    expect(runId).toBeTruthy();
    return runId;
  }

  async function getStatus(runId: string) {
    const response = await fetch(`${baseUrl}/runs/${runId}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  it('rejects an invalid jobSpec with field-level issues', async () => {
    const response = await fetch(`${baseUrl}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobSpec: { jobTitle: '' } }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      issues: { path: string; message: string }[];
    };
    const paths = body.issues.map((issue) => issue.path);
    expect(paths).toContain('jobTitle');
    expect(paths).toContain('jobDescription');
    expect(children).toHaveLength(0);
  });

  it('writes the jobspec, spawns the CLI with run flags, and reports running', async () => {
    const runId = await startRun({ ...validBody, count: 7, maxValidations: 3 });

    const runDir = Path.join(runsDir, runId);
    const jobSpecOnDisk = JSON.parse(fs.readFileSync(Path.join(runDir, 'jobspec.json'), 'utf8'));
    expect(jobSpecOnDisk.jobTitle).toBe('Staff Engineer');

    expect(spawnedArgs).toHaveLength(1);
    const args = spawnedArgs[0]!;
    expect(args.slice(0, 1)).toEqual(['recruit']);
    expect(args).toContain('--progress');
    expect(args[args.indexOf('--params') + 1]).toBe(Path.join(runDir, 'jobspec.json'));
    expect(args[args.indexOf('--run-dir') + 1]).toBe(runDir);
    expect(args[args.indexOf('--count') + 1]).toBe('7');
    expect(args[args.indexOf('--max-validations') + 1]).toBe('3');

    const { status, body } = await getStatus(runId);
    expect(status).toBe(200);
    expect(body.state).toBe('running');
  });

  it('parses NDJSON progress lines into latest, ignoring non-matching lines', async () => {
    const runId = await startRun();
    const child = children[0]!;

    child.stdout.write('plain human log line\n');
    child.stdout.write(`${JSON.stringify({ unrelated: true })}\n`);
    child.stdout.write(
      `${JSON.stringify({ phase: 'websetCollect', message: 'collected 5', itemsDiscovered: 5, websetId: 'ws_live' })}\n`,
    );

    await vi.waitFor(async () => {
      const { body } = await getStatus(runId);
      expect(body.latest).toEqual({
        phase: 'websetCollect',
        message: 'collected 5',
        itemsDiscovered: 5,
        // websetId is a schema field since the CLI stamps it for resumability.
        websetId: 'ws_live',
      });
      expect(body.websetId).toBe('ws_live');
    });
  });

  it('transitions running -> succeeded and includes the report', async () => {
    const runId = await startRun();
    const child = children[0]!;
    const runDir = Path.join(runsDir, runId);

    expect((await getStatus(runId)).body.state).toBe('running');

    fs.writeFileSync(Path.join(runDir, 'report.json'), JSON.stringify(makeRunReport('ws_done')));
    child.emit('close', 0);

    await vi.waitFor(async () => {
      const { body } = await getStatus(runId);
      expect(body.state).toBe('succeeded');
      expect(body.websetId).toBe('ws_done');
      expect((body.report as RunReport).websetId).toBe('ws_done');
      // The results page's "Open audit notebook" button depends on this field.
      expect(body.notebookDir).toBe('/tmp/fake-notebook-dir');
    });
  });

  it('marks the run failed with the stderr tail and preserves websetId on non-zero exit', async () => {
    const runId = await startRun();
    const child = children[0]!;

    child.stdout.write(
      `${JSON.stringify({ phase: 'websetCreate', message: 'created', websetId: 'ws_resume' })}\n`,
    );
    child.stderr.write('Error: exa rate limit exceeded\n');
    child.emit('close', 1);

    await vi.waitFor(async () => {
      const { body } = await getStatus(runId);
      expect(body.state).toBe('failed');
      const error = body.error as { tag: string; message: string };
      expect(error.message).toContain('exa rate limit exceeded');
      expect(body.websetId).toBe('ws_resume');
    });
  });

  it('falls back to disk for an unknown runId with a report.json', async () => {
    const runDir = Path.join(runsDir, 'restartedrun');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(Path.join(runDir, 'report.json'), JSON.stringify(makeRunReport('ws_disk')));

    const { status, body } = await getStatus('restartedrun');
    expect(status).toBe(200);
    expect(body.state).toBe('succeeded');
    expect(body.websetId).toBe('ws_disk');
    expect((body.report as RunReport).websetId).toBe('ws_disk');
  });

  it('404s for a runId with no memory entry and no report on disk', async () => {
    const { status } = await getStatus('doesnotexist');
    expect(status).toBe(404);
  });

  it('planOnly: spawns with --plan-only, surfaces the plan as awaiting-approval', async () => {
    const runId = await startRun({ ...validBody, count: 7, planOnly: true });
    const runDir = Path.join(runsDir, runId);

    expect(spawnedArgs[0]).toContain('--plan-only');
    expect((await getStatus(runId)).body.state).toBe('running');

    fs.writeFileSync(Path.join(runDir, 'plan.json'), JSON.stringify(makePlan()));
    children[0]!.emit('close', 0);

    await vi.waitFor(async () => {
      const { body } = await getStatus(runId);
      expect(body.state).toBe('awaiting-approval');
      expect((body.plan as { query: string }).query).toBe('substation engineers near Knoxville');
    });
  });

  it('approve: writes the edited plan, respawns with --plan, and runs to succeeded', async () => {
    const runId = await startRun({ ...validBody, maxValidations: 9, planOnly: true });
    const runDir = Path.join(runsDir, runId);
    fs.writeFileSync(Path.join(runDir, 'plan.json'), JSON.stringify(makePlan()));
    children[0]!.emit('close', 0);
    await vi.waitFor(async () => {
      expect((await getStatus(runId)).body.state).toBe('awaiting-approval');
    });

    const edited = { ...makePlan(), count: 40 };
    const response = await fetch(`${baseUrl}/runs/${runId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: edited }),
    });
    expect(response.status).toBe(200);

    // The edited plan is on disk and the second child runs it.
    const planOnDisk = JSON.parse(fs.readFileSync(Path.join(runDir, 'plan.json'), 'utf8'));
    expect(planOnDisk.count).toBe(40);
    expect(spawnedArgs).toHaveLength(2);
    const args = spawnedArgs[1]!;
    expect(args).not.toContain('--plan-only');
    expect(args[args.indexOf('--plan') + 1]).toBe(Path.join(runDir, 'plan.json'));
    expect(args[args.indexOf('--count') + 1]).toBe('40');
    expect(args[args.indexOf('--max-validations') + 1]).toBe('9');
    expect((await getStatus(runId)).body.state).toBe('running');

    fs.writeFileSync(Path.join(runDir, 'report.json'), JSON.stringify(makeRunReport('ws_appr')));
    children[1]!.emit('close', 0);
    await vi.waitFor(async () => {
      const { body } = await getStatus(runId);
      expect(body.state).toBe('succeeded');
      expect(body.websetId).toBe('ws_appr');
    });
  });

  it('approve: 409 unless awaiting-approval, 400 on an invalid plan', async () => {
    const runId = await startRun({ ...validBody, planOnly: true });
    const runDir = Path.join(runsDir, runId);

    // Still running the plan phase → 409.
    const early = await fetch(`${baseUrl}/runs/${runId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: makePlan() }),
    });
    expect(early.status).toBe(409);

    fs.writeFileSync(Path.join(runDir, 'plan.json'), JSON.stringify(makePlan()));
    children[0]!.emit('close', 0);
    await vi.waitFor(async () => {
      expect((await getStatus(runId)).body.state).toBe('awaiting-approval');
    });

    // Zero criteria violates the plan schema → 400, run still awaiting.
    const invalid = await fetch(`${baseUrl}/runs/${runId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: { ...makePlan(), criteria: [] } }),
    });
    expect(invalid.status).toBe(400);
    expect((await getStatus(runId)).body.state).toBe('awaiting-approval');
    expect(spawnedArgs).toHaveLength(1);
  });

  it('concurrent approvals: exactly one wins, one 409s, one execute child spawns', async () => {
    // Greptile P1 on PR #12: both requests passed the state check before the
    // awaited plan write, double-spawning discovery for the same runDir.
    const runId = await startRun({ ...validBody, planOnly: true });
    const runDir = Path.join(runsDir, runId);
    fs.writeFileSync(Path.join(runDir, 'plan.json'), JSON.stringify(makePlan()));
    children[0]!.emit('close', 0);
    await vi.waitFor(async () => {
      expect((await getStatus(runId)).body.state).toBe('awaiting-approval');
    });

    const approve = () =>
      fetch(`${baseUrl}/runs/${runId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: makePlan() }),
      });
    const [first, second] = await Promise.all([approve(), approve()]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(spawnedArgs).toHaveLength(2); // the plan child + exactly ONE execute child
    expect((await getStatus(runId)).body.state).toBe('running');
  });

  it('rejects planOnly combined with websetId', async () => {
    const response = await fetch(`${baseUrl}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validBody, planOnly: true, websetId: 'ws_1' }),
    });
    expect(response.status).toBe(400);
    expect(children).toHaveLength(0);
  });

  it('404s on the csv route before candidates.csv exists, then serves it as a download', async () => {
    const runId = await startRun();

    const before = await fetch(`${baseUrl}/runs/${runId}/csv`);
    expect(before.status).toBe(404);

    fs.writeFileSync(Path.join(runsDir, runId, 'candidates.csv'), 'name,url\nAda,https://a\n');
    const after = await fetch(`${baseUrl}/runs/${runId}/csv`);
    expect(after.status).toBe(200);
    expect(after.headers.get('content-disposition')).toContain('attachment');
    expect(after.headers.get('content-disposition')).toContain('candidates.csv');
    expect(await after.text()).toContain('Ada');
  });
});
