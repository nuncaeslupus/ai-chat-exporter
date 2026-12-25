import { beforeEach, describe, expect, it, vi } from 'vitest';
import { connectTransfer } from '../../utils/transfer';

type Transfer = typeof import('../../../src/shared/transfer');

describe('chat transfer', () => {
  let sizes: number[];
  let transfer: Transfer;
  beforeEach(async () => {
    vi.resetModules();
    sizes = connectTransfer();
    transfer = await import('../../../src/shared/transfer');
  });

  it('brings the value over once, with its dates', async () => {
    const chat = { title: 'Garden', exportedAt: new Date(5), pairs: [{ timestamp: new Date(7) }] };
    const id = transfer.offer(chat);
    expect(await transfer.collect(3, id)).toEqual(chat);
    await expect(transfer.collect(3, id)).rejects.toThrow('The chat page is gone');
  });

  it('sends a long chat in pieces and never cuts an emoji', async () => {
    const limit = 8 * 1024 * 1024;
    // One character of JSON quote first, so the emoji sits across the limit.
    const text = `${'a'.repeat(limit - 2)}🌷${'b'.repeat(limit)}`;
    expect(await transfer.collect(3, transfer.offer(text))).toBe(text);
    expect(sizes).toHaveLength(3);
    expect(sizes[0]).toBe(limit - 1);
  });
});
