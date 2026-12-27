import { afterEach, expect, it, vi } from 'vitest';
import { setVoiceEnabled, speak, startListening } from './speech';

afterEach(() => {
  setVoiceEnabled(true);
  vi.unstubAllGlobals();
});

it('keeps spoken replies in order until muted', () => {
  const synthesis = { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] };
  vi.stubGlobal('window', { speechSynthesis: synthesis });
  vi.stubGlobal('speechSynthesis', synthesis);
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} });
  speak('Hello');
  speak('Yes');
  expect(synthesis.cancel).not.toHaveBeenCalled();
  setVoiceEnabled(false);
  speak('No');
  expect(synthesis.cancel).toHaveBeenCalledOnce();
  expect(synthesis.speak.mock.calls.map(([u]) => u.text)).toEqual(['hello', 'yes']);
});

it('reports microphone denial once even when the browser also fires end', () => {
  const end = vi.fn();
  const recognition = { start() {}, onerror: vi.fn(), onend: vi.fn() };
  vi.stubGlobal('window', { SpeechRecognition: class { constructor() { return recognition; } } });
  startListening(vi.fn(), end);
  recognition.onerror({ error: 'not-allowed' });
  recognition.onend?.();
  expect(end).toHaveBeenCalledExactlyOnceWith('not-allowed');
});
