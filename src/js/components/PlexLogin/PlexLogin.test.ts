import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

import * as bridge from 'js/services/bridge';
import * as plexTools from 'js/services/plexTools';

import PageLogin from '../PageLogin/PageLogin';

vi.mock('js/services/plexTools', () => ({
  createLinkPin: vi.fn(),
  pollLinkPin: vi.fn(),
  signInWithPassword: vi.fn(),
  linkPinPollIntervalMs: 2500,
}));
vi.mock('js/services/bridge', () => ({ completePlexLogin: vi.fn() }));

const plex = plexTools as unknown as {
  createLinkPin: ReturnType<typeof vi.fn>;
  pollLinkPin: ReturnType<typeof vi.fn>;
  signInWithPassword: ReturnType<typeof vi.fn>;
};
const complete = bridge.completePlexLogin as unknown as ReturnType<typeof vi.fn>;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Tesla login page', () => {
  let root: Root;
  let container: HTMLDivElement;

  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    plex.createLinkPin.mockResolvedValue({ id: 1, code: 'F5BL', expiresIn: 900 });
    plex.pollLinkPin.mockResolvedValue(null);
    container = document.createElement('div');
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(PageLogin)));
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  test('shows the link code and only the needed login options', () => {
    expect(container.textContent).toContain('F5BL');
    expect(container.textContent).toContain('plex.tv/link');
    expect(container.textContent).toContain('Mit E-Mail und Passwort anmelden');
    expect(container.textContent).toContain('Mit Jellyfin anmelden');
    expect(container.textContent).not.toMatch(/Google|Apple|Facebook|Download/i);
  });

  test('logs in once the code is authorised on the phone', async () => {
    plex.pollLinkPin.mockResolvedValue('token');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    await flush();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  test('offers a new code after the timeout', async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(901000);
    });
    await flush();
    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Neuen Code'));
    expect(button).toBeTruthy();
    await act(async () => {
      button!.click();
    });
    await flush();
    expect(plex.createLinkPin).toHaveBeenCalledTimes(2);
  });
});
