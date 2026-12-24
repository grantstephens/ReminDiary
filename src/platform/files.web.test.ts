import { pickCsv } from './files.web';

interface FakeInput {
  oncancel?: () => void;
  onchange?: () => void;
  files?: { name: string; text(): Promise<string> }[];
  click(): void;
}

/** stubPicker stands in for the browser's file dialog; `onOpen` is the user. */
function stubPicker(onOpen: (input: FakeInput) => void) {
  const input: FakeInput = { click: () => onOpen(input) };
  Object.assign(globalThis, { document: { createElement: () => input } });
}

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
});

test('dismissing the picker resolves null rather than hanging', async () => {
  stubPicker((input) => input.oncancel?.());
  await expect(pickCsv()).resolves.toBeNull();
});

test('a file that cannot be read rejects instead of looking like a cancel', async () => {
  stubPicker((input) => {
    input.files = [{ name: 'a.csv', text: () => Promise.reject(new Error('unreadable')) }];
    input.onchange?.();
  });
  await expect(pickCsv()).rejects.toThrow('unreadable');
});
