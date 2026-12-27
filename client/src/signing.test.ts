import { describe, expect, it, vi } from 'vitest';
import type { AvatarEvents } from './avatar';
import { SigningQueue, signWords } from './signing';

function setup() {
  const signText = vi.fn((_text: string, _events?: AvatarEvents) => {});
  const stop = vi.fn();
  const count = vi.fn();
  const queue = new SigningQueue({ signText, stop }, {}, count);
  return { queue, signText, stop, count };
}

describe('signing messages', () => {
  it('matches natural speech to the thank-you sign and separates words', () => {
    expect(signWords("Thank you! I'm Jo-Ann.")).toEqual(['THANK-YOU', 'IM', 'JO', 'ANN']);
    expect(signWords('THANK-YOU')).toEqual(['THANK-YOU']);
  });

  it('keeps dotted initials together without joining sentences', () => {
    expect(signWords('I.L.Y. Hello.Yes')).toEqual(['ILY', 'HELLO', 'YES']);
  });

  it('plays overlapping replies once in order, skipping text-only messages', () => {
    const { queue, count, signText } = setup();
    queue.enqueue('Hello');
    queue.enqueue('123 -');
    queue.enqueue('Yes');
    queue.enqueue('Thanks');
    expect(signText).toHaveBeenCalledTimes(1);
    for (const [index, text] of ['Hello', 'Yes', 'Thanks'].entries()) {
      const [message, events] = signText.mock.calls[index];
      expect(message).toBe(text);
      events!.onDone!();
    }
    expect(signText).toHaveBeenCalledTimes(3);
    expect(count.mock.calls.flat()).toEqual([1, 2, 3, 2, 1, 0]);
  });

  it('drops pending signs on stop and immediately accepts a new message', () => {
    const { queue, stop, signText } = setup();
    queue.enqueue('Hello');
    queue.enqueue('Yes');
    queue.stop();
    queue.enqueue('No');
    expect(stop).toHaveBeenCalledOnce();
    expect(signText.mock.calls.map(([text]) => text)).toEqual(['Hello', 'No']);
  });
});
