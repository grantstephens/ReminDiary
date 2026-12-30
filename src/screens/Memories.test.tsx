import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { JournalProvider, useJournal, type JournalValue } from '../JournalContext';
import { ThemeProvider } from '../ThemeContext';
import type { Entry } from '../domain/entry';
import type { Store } from '../domain/store';
import { SqliteStore } from '../storage/SqliteStore';
import { openNodeSqlite } from '../storage/nodeSqlite';
import { MemoriesScreen, yearsAgoLabel } from './Memories';

jest.mock('../platform/confirm');
jest.mock('../platform/themePreference');
jest.mock('../platform/lifecycle');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { onAppShown } = require('../platform/lifecycle') as { onAppShown: jest.Mock };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { notify } = require('../platform/confirm') as { notify: jest.Mock };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getThemeMode } = require('../platform/themePreference') as { getThemeMode: jest.Mock };

// Deliberately NOT the real current year. Every other suite pins a date in the
// present, which means a screen that read the wall clock instead of the
// injected now() would coincidentally still pass. Here it cannot.
const now = () => new Date('2031-08-19T12:00:00Z');
const entry = (date: string, body: string): Entry => ({
  date,
  body,
  created: `${date}T12:00:00Z`,
  updated: `${date}T12:00:00Z`,
});

let store: Store;
beforeEach(async () => {
  store = await SqliteStore.open(openNodeSqlite(':memory:'));
  notify.mockReset();
  notify.mockResolvedValue(undefined);
  getThemeMode.mockReset();
  getThemeMode.mockResolvedValue(null);
  onAppShown.mockReset();
  onAppShown.mockImplementation(() => () => {});
});
afterEach(async () => {
  await store.close();
});

const renderMemories = () =>
  render(
    <ThemeProvider>
      <JournalProvider store={store} now={now}>
        <MemoriesScreen />
      </JournalProvider>
    </ThemeProvider>,
  );

test('shows previous years newest first', async () => {
  await store.putAll([
    entry('2022-08-19', 'nine years ago'),
    entry('2030-08-19', 'last year'),
    entry('2025-08-19', 'six years ago'),
  ]);
  await renderMemories();
  await waitFor(() => expect(screen.getByText('last year')).toBeTruthy());

  const headings = screen.getAllByTestId(/memories-heading-/);
  expect(headings.map((h) => h.props.children)).toEqual([
    '2030 — 1 year ago',
    '2025 — 6 years ago',
    '2022 — 9 years ago',
  ]);
});

// The current year is what you just wrote. This screen is about the others.
test('excludes the current year', async () => {
  await store.putAll([entry('2031-08-19', 'today'), entry('2030-08-19', 'last year')]);
  await renderMemories();
  await waitFor(() => expect(screen.getByText('last year')).toBeTruthy());
  expect(screen.queryByText('today')).toBeNull();
});

// Split rather than combined: when this fails you want to know WHICH axis
// broke, and a screen this thin on tests is the wrong place to economise.
test('ignores the same month on a different day', async () => {
  await store.putAll([entry('2030-08-18', 'wrong day')]);
  await renderMemories();
  await waitFor(() => expect(screen.getByTestId('memories-empty')).toBeTruthy());
});

test('ignores the same day in a different month', async () => {
  await store.putAll([entry('2030-09-19', 'wrong month')]);
  await renderMemories();
  await waitFor(() => expect(screen.getByTestId('memories-empty')).toBeTruthy());
});

// Belt and braces. The storage contract already pins leap-day exactness via
// substr(date, 6); this asserts the screen adds no date fuzzing of its own.
test('a leap day matches only a leap day', async () => {
  const leapNow = () => new Date('2032-02-29T12:00:00Z');
  await store.putAll([entry('2028-02-29', 'leap'), entry('2029-02-28', 'not leap')]);
  await render(
    <ThemeProvider>
      <JournalProvider store={store} now={leapNow}>
        <MemoriesScreen />
      </JournalProvider>
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByText('leap')).toBeTruthy());
  expect(screen.queryByText('not leap')).toBeNull();
});

// "Nothing crashes on a user's phone" - the invariant Task 10's review found
// stated everywhere and tested nowhere. A rejecting store must reach the user
// as a notification, not an unhandled rejection.
test('a store failure surfaces as a notification rather than a crash', async () => {
  // Explicit binding, not a spread: spreading a class instance copies its own
  // enumerable fields only, so un-overridden methods would come back undefined.
  const broken: Store = {
    get: store.get.bind(store),
    put: store.put.bind(store),
    putAll: store.putAll.bind(store),
    delete: store.delete.bind(store),
    onThisDay: async () => {
      throw new Error('database is locked');
    },
    dates: store.dates.bind(store),
    all: store.all.bind(store),
    close: store.close.bind(store),
  };
  await render(
    <ThemeProvider>
      <JournalProvider store={broken} now={now}>
        <MemoriesScreen />
      </JournalProvider>
    </ThemeProvider>,
  );
  await waitFor(() =>
    expect(notify).toHaveBeenCalledWith('Could not read your memories', 'database is locked'),
  );
});

test('the empty state names the day', async () => {
  await renderMemories();
  await waitFor(() => {
    expect(screen.getByTestId('memories-empty').props.children).toBe(
      'Nothing from previous years yet. Come back next 19 August.',
    );
  });
});

function OpenDateProbe({ onReady }: { onReady: (value: JournalValue['openDate']) => void }) {
  const { openDate } = useJournal();
  onReady(openDate);
  return null;
}

test('tapping an entry asks to open it for editing', async () => {
  await store.putAll([entry('2030-08-19', 'last year')]);
  let latest: JournalValue['openDate'] = null;
  await render(
    <ThemeProvider>
      <JournalProvider store={store} now={now}>
        <MemoriesScreen />
        <OpenDateProbe onReady={(value) => { latest = value; }} />
      </JournalProvider>
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByText('last year')).toBeTruthy());

  await act(async () => {
    fireEvent.press(screen.getByTestId('memories-item-2030'));
  });
  expect(latest!.date).toBe('2030-08-19');
});

test('pluralises the year label', () => {
  expect(yearsAgoLabel(1)).toBe('1 year ago');
  expect(yearsAgoLabel(2)).toBe('2 years ago');
  expect(yearsAgoLabel(9)).toBe('9 years ago');
});

describe('fallback ladder', () => {
  test('shows the largest available period when there is no anniversary', async () => {
    await store.putAll([
      entry('2031-06-20', '60 days ago'), // 60 days before 2031-08-19
      entry('2031-08-12', '7 days ago'), // 7 days before 2031-08-19
    ]);
    await renderMemories();
    await waitFor(() => expect(screen.getByText('60 days ago')).toBeTruthy());

    expect(screen.queryByText('7 days ago')).toBeNull();
    expect(screen.getByTestId('memories-fallback-heading').props.children).toBe(
      'Fri 20 Jun 2031 — 2 months ago',
    );
  });

  test('falls back even when older, unrelated data exists, if this exact day was always skipped', async () => {
    await store.putAll([
      entry('2028-01-01', 'a different month and day entirely'),
      entry('2031-07-20', '30 days ago'), // 30 days before 2031-08-19
    ]);
    await renderMemories();
    await waitFor(() => expect(screen.getByText('30 days ago')).toBeTruthy());
    expect(screen.getByTestId('memories-fallback-heading').props.children).toBe(
      'Sun 20 Jul 2031 — 1 month ago',
    );
  });

  test('falls through to the empty state when no ladder period has an entry', async () => {
    await renderMemories();
    await waitFor(() => expect(screen.getByTestId('memories-empty')).toBeTruthy());
    expect(screen.queryByTestId('memories-fallback-heading')).toBeNull();
  });

  test('a real anniversary takes priority over the fallback ladder', async () => {
    await store.putAll([
      entry('2030-08-19', 'last year'),
      entry('2031-08-12', 'fallback candidate'),
    ]);
    await renderMemories();
    await waitFor(() => expect(screen.getByText('last year')).toBeTruthy());
    expect(screen.queryByText('fallback candidate')).toBeNull();
    expect(screen.queryByTestId('memories-fallback-heading')).toBeNull();
  });

  test('tapping the fallback entry asks to open it for editing', async () => {
    await store.putAll([entry('2031-07-20', '30 days ago')]);
    let latest: JournalValue['openDate'] = null;
    await render(
      <ThemeProvider>
        <JournalProvider store={store} now={now}>
          <MemoriesScreen />
          <OpenDateProbe onReady={(value) => { latest = value; }} />
        </JournalProvider>
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByText('30 days ago')).toBeTruthy());

    await act(async () => {
      fireEvent.press(screen.getByTestId('memories-fallback'));
    });
    expect(latest!.date).toBe('2031-07-20');
  });
});

describe('looking at neighbouring days', () => {
  const press = async (testID: string) => {
    await act(async () => {
      fireEvent.press(screen.getByTestId(testID));
    });
  };

  test('stepping back shows that day, this year included, and back to today drops it again', async () => {
    await store.putAll([
      entry('2031-08-19', 'today'),
      entry('2031-08-18', 'yesterday'),
      entry('2030-08-18', 'a year before yesterday'),
      entry('2030-08-19', 'last year'),
    ]);
    await renderMemories();
    await waitFor(() => expect(screen.getByText('last year')).toBeTruthy());

    await press('memories-prev');
    await waitFor(() => expect(screen.getByText('yesterday')).toBeTruthy());
    expect(screen.getByText('a year before yesterday')).toBeTruthy();
    expect(screen.queryByText('last year')).toBeNull();
    expect(screen.queryByTestId('memories-add')).toBeNull();

    await press('memories-today');
    await waitFor(() => expect(screen.getByText('last year')).toBeTruthy());
    expect(screen.queryByText('today')).toBeNull();
  });

  test('a blank past day offers to write it', async () => {
    let latest: JournalValue['openDate'] = null;
    await render(
      <ThemeProvider>
        <JournalProvider store={store} now={now}>
          <MemoriesScreen />
          <OpenDateProbe onReady={(value) => { latest = value; }} />
        </JournalProvider>
      </ThemeProvider>,
    );

    await press('memories-prev');
    await press('memories-prev');
    await waitFor(() => expect(screen.getByTestId('memories-add')).toBeTruthy());
    await press('memories-add');
    expect(latest!.date).toBe('2031-08-17');
  });

  test('jumping back a year offers to write that date, with ages counted from today', async () => {
    await store.putAll([
      entry('2031-08-19', 'today'),
      entry('2029-08-19', 'two years back'),
    ]);
    let latest: JournalValue['openDate'] = null;
    await render(
      <ThemeProvider>
        <JournalProvider store={store} now={now}>
          <MemoriesScreen />
          <OpenDateProbe onReady={(value) => { latest = value; }} />
        </JournalProvider>
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByText('two years back')).toBeTruthy());

    await press('memories-prev-year');
    await waitFor(() => expect(screen.getByTestId('memories-add')).toBeTruthy());
    const headings = screen.getAllByTestId(/memories-heading-/);
    expect(headings.map((h) => h.props.children)).toEqual([
      'Tue 19 Aug 2031',
      '2029 — 2 years ago',
    ]);
    await press('memories-add');
    expect(latest!.date).toBe('2030-08-19');

    await press('memories-next-year');
    await waitFor(() => expect(screen.queryByTestId('memories-today')).toBeNull());
    expect(screen.queryByText('today')).toBeNull();
  });

  test('there is no jumping a year past today', async () => {
    await renderMemories();
    await press('memories-next-year');
    expect(screen.getByTestId('memories-date').props.children).toBe('Tue 19 Aug 2031');
  });

  test('a future day shows previous years only, with nothing to add', async () => {
    await store.putAll([entry('2030-08-20', 'the twentieth last year')]);
    await renderMemories();

    await press('memories-next');
    await waitFor(() => expect(screen.getByText('the twentieth last year')).toBeTruthy());
    expect(screen.queryByTestId('memories-add')).toBeNull();
  });
});

test('reopening the app on a new day shows that day\'s anniversaries', async () => {
  await store.putAll([entry('2030-08-19', 'the nineteenth'), entry('2030-08-20', 'the twentieth')]);
  let current = now();
  let shown: (() => void) | null = null;
  onAppShown.mockImplementation((cb: () => void) => {
    shown = cb;
    return () => {};
  });
  const clock = () => current;
  await render(
    <ThemeProvider>
      <JournalProvider store={store} now={clock}>
        <MemoriesScreen />
      </JournalProvider>
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByText('the nineteenth')).toBeTruthy());

  current = new Date('2031-08-20T12:00:00Z');
  await act(async () => shown!());

  await waitFor(() => expect(screen.getByText('the twentieth')).toBeTruthy());
  expect(screen.queryByText('the nineteenth')).toBeNull();
});
