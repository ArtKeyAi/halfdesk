import { describe, expect, it } from 'vitest';
import { submissionState } from './market-submit';
import { SubmissionReceipt } from './submissions';

const pending = { id: 'a1'.repeat(12), status: 'pending', slug: 'notes', version: '1.0.0', reason: null, published: null, createdAt: 1, decidedAt: null };

describe('submission receipts', () => {
  it("reads the server's receipt and refuses one off the contract", () => {
    expect(SubmissionReceipt.parse(pending)).toEqual(pending);
    expect(SubmissionReceipt.safeParse({ ...pending, id: 'not-hex' }).success).toBe(false);
    expect(SubmissionReceipt.safeParse({ ...pending, status: 'published' }).success).toBe(false);
  });

  it('maps each status to the words the app shows', () => {
    const read = (change: object) => submissionState(SubmissionReceipt.parse({ ...pending, ...change }));
    expect(read({})).toEqual({ label: 'In review', reason: null });
    expect(read({ status: 'approved', decidedAt: 2, published: { slug: 'notes', version: '1.0.0', sha256: 'f'.repeat(64) } })).toEqual({ label: 'Published', reason: null });
    expect(read({ status: 'rejected', decidedAt: 2, reason: ' Add a screenshot. ' })).toEqual({ label: 'Not accepted', reason: 'Add a screenshot.' });
    expect(read({ status: 'rejected', decidedAt: 2, reason: null })).toEqual({ label: 'Not accepted', reason: null });
  });
});
