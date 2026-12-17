import { lazyWithPreload, preloadLazyComponents, retryImport } from './lazyWithPreload';

describe('retryImport', () => {
  test('retries a failed dynamic import and resolves once the network is back', async () => {
    const module = { default: () => null };
    const importer = vi
      .fn()
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
      .mockResolvedValue(module);
    await expect(retryImport(importer, 3, 1)).resolves.toBe(module);
    expect(importer).toHaveBeenCalledTimes(3);
  });

  test('rejects after the last retry', async () => {
    const importer = vi.fn().mockRejectedValue(new Error('offline'));
    await expect(retryImport(importer, 2, 1)).rejects.toThrow('offline');
    expect(importer).toHaveBeenCalledTimes(3);
  });
});

describe('preloadLazyComponents', () => {
  test('fetches every registered chunk once, even when one fails', async () => {
    const ok = vi.fn().mockResolvedValue({ default: () => null });
    const broken = vi.fn().mockRejectedValue(new Error('offline'));
    lazyWithPreload(ok);
    lazyWithPreload(broken);
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 2; i++) {
        const run = preloadLazyComponents();
        await vi.runAllTimersAsync();
        await run;
      }
    } finally {
      vi.useRealTimers();
    }
    expect(ok).toHaveBeenCalledTimes(1);
    expect(broken).toHaveBeenCalledTimes(8); // 1 try + 3 retries, per preload pass
  });
});
