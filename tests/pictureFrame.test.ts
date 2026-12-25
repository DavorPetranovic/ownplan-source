// @vitest-environment jsdom
/** How long the hidden page that takes pictures may take to start: the time the page is at work, not the clock. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPictureFrame } from '@render/picture/pictureFrame';

let now = 0;
beforeEach(() => {
  now = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** `looks` of the page at its clock, each `ms` after the one before. */
const pass = async (looks: number, ms = 1000): Promise<void> => {
  for (let i = 0; i < looks; i++) {
    now += ms;
    await vi.advanceTimersByTimeAsync(1000);
  }
};

describe('the page pictures are taken in', () => {
  const open = () => {
    const said: string[] = [];
    void openPictureFrame().then(
      () => said.push('ready'),
      (e: Error) => said.push(e.message),
    );
    return said;
  };

  it('is given up after three minutes of work', async () => {
    const said = open();
    await pass(170);
    expect([said, document.querySelectorAll('iframe').length]).toEqual([[], 1]);
    await pass(15);
    expect([said, document.querySelectorAll('iframe').length]).toEqual([['The picture could not be started'], 0]);
  });

  it('is waited for while the computer sleeps or the page stands still', async () => {
    const said = open();
    await pass(1, 3_600_000);
    await pass(20, 5000);
    expect(said).toEqual([]);
    const { pictureHost } = document.querySelector('iframe') as HTMLIFrameElement & { pictureHost: { ready: (s: object) => void } };
    pictureHost.ready({ close: () => {} });
    await pass(300);
    expect(said).toEqual(['ready']);
  });
});
