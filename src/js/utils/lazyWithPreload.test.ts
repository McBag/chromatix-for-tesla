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
  test('supports per-component .preload() and respects priority order', async () => {
    const order: string[] = [];
    const low = vi.fn().mockImplementation(async () => {
      order.push('low');
      return { default: () => null };
    });
    const high = vi.fn().mockImplementation(async () => {
      order.push('high');
      return { default: () => null };
    });
    const direct = vi.fn().mockImplementation(async () => {
      order.push('direct');
      return { default: () => null };
    });

    lazyWithPreload(low, { priority: 'low' });
    lazyWithPreload(high, { priority: 'high' });
    const DirectComp = lazyWithPreload(direct);

    // Explicit preload loads once and is skipped by subsequent preloadLazyComponents passes
    await DirectComp.preload();
    expect(direct).toHaveBeenCalledTimes(1);

    await preloadLazyComponents(1);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(order.indexOf('high')).toBeGreaterThan(-1);
    expect(order.indexOf('low')).toBeGreaterThan(order.indexOf('high'));
  });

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
