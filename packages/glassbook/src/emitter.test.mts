import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import Path from 'node:path';
import { writeJsonFile } from './emitter.mjs';

describe('writeJsonFile', () => {
  it('writes pretty-printed JSON that round-trips', async () => {
    const dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'glassbook-emitter-'));
    const value = { websetId: 'webset_1', items: [{ itemId: 'a', values: null }] };

    await writeJsonFile(dir, 'recruiter-run.json', value);

    const raw = await fs.readFile(Path.join(dir, 'recruiter-run.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual(value);
    expect(raw).toContain('\n  '); // pretty-printed for human audit
    await fs.rm(dir, { recursive: true, force: true });
  });
});
