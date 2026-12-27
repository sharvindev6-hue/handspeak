import type { Avatar, AvatarEvents } from './avatar';

export function signWords(text: string): string[] {
  return text.toUpperCase().replace(/\b[A-Z](?:\.[A-Z])+\b/g, initials => initials.replaceAll('.', ''))
    .replace(/['’]/g, '').replace(/[^A-Z]+/g, ' ')
    .replace(/\bTHANK YOU\b/g, 'THANK-YOU').split(' ').filter(Boolean);
}

export class SigningQueue {
  private messages: string[] = [];

  constructor(
    private avatar: Pick<Avatar, 'signText' | 'stop'>,
    private events: Pick<AvatarEvents, 'onLetter' | 'onWord'>,
    private onCount: (count: number) => void,
  ) {}

  enqueue(text: string) {
    if (!signWords(text).length) return;
    this.messages.push(text);
    this.onCount(this.messages.length);
    if (this.messages.length === 1) this.playNext();
  }

  stop() {
    this.avatar.stop();
    this.messages = [];
    this.onCount(0);
  }

  private playNext() {
    this.avatar.signText(this.messages[0], {
      ...this.events,
      onDone: () => {
        this.messages.shift();
        this.onCount(this.messages.length);
        if (this.messages.length) this.playNext();
      },
    });
  }
}
