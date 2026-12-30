import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { PanResponder, ScrollView, StyleSheet, View } from 'react-native';
import { Button, IconButton, Text, TouchableRipple } from 'react-native-paper';

import { useJournal } from '../JournalContext';
import {
  addDays,
  dayOf,
  displayDate,
  displayDayMonth,
  monthOf,
  stepYear,
  today,
  yearOf,
  type JournalDate,
} from '../domain/date';
import type { Entry } from '../domain/entry';
import { FALLBACK_PERIODS } from '../domain/fallbackMemory';
import { notify } from '../platform/confirm';
import { useTheme } from '../ThemeContext';
import type { Theme } from '../theme';

/** yearsAgoLabel renders the relative age of an entry. */
export function yearsAgoLabel(years: number): string {
  return years === 1 ? '1 year ago' : `${years} years ago`;
}

/**
 * emptyMemoriesText is the first-year empty state, naming the day so it reads
 * as an invitation rather than an error.
 */
export function emptyMemoriesText(day: JournalDate): string {
  return `Nothing from previous years yet. Come back next ${displayDayMonth(day)}.`;
}

/** How far a horizontal drag has to travel to change the day. */
const SWIPE_DISTANCE = 50;

interface Loaded {
  /** The day these memories belong to. */
  day: JournalDate;
  /** Today, as of when these were read. */
  current: JournalDate;
  entries: Entry[];
  fallback: { entry: Entry; label: string } | null;
  /** True when day is in the past and has no entry of its own. */
  missing: boolean;
}

/**
 * Memories is the On This Day screen: every previous year with an entry for
 * today's month and day, newest first. No cap and no paging — a dozen
 * anniversaries means a dozen entries in one scrollable list.
 *
 * Swiping or the arrows step to neighbouring days, and the year buttons to the
 * same date in other years, for filling in a gap. Away from today the list
 * includes the day itself, not only previous years, and offers to write it if
 * it is blank.
 */
export function MemoriesScreen() {
  const { store, now, currentDay, revision, openWrite } = useJournal();
  const { theme } = useTheme();
  const styles = createStyles(theme);
  // null follows today, including across midnight.
  const [browsed, setBrowsed] = useState<JournalDate | null>(null);
  const [loaded, setLoaded] = useState<Loaded>(() => ({
    day: today(now()),
    current: today(now()),
    entries: [],
    fallback: null,
    missing: false,
  }));

  const browse = useCallback(
    (move: (from: JournalDate) => JournalDate) => {
      setBrowsed((from) => {
        const current = today(now());
        const next = move(from ?? current);
        return next === current ? null : next;
      });
    },
    [now],
  );
  const step = useCallback((days: number) => browse((from) => addDays(from, days)), [browse]);

  // Dragging right pulls the previous day into view, as turning a page back
  // would. Only clearly horizontal drags are claimed, leaving scrolls and taps.
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) =>
          Math.abs(g.dx) > 20 && Math.abs(g.dx) > 2 * Math.abs(g.dy),
        onPanResponderRelease: (_, g) => {
          if (Math.abs(g.dx) >= SWIPE_DISTANCE) step(g.dx > 0 ? -1 : 1);
        },
      }),
    [step],
  );

  // revision and currentDay are the refresh triggers, not screen focus. Nothing
  // but this app can change the data, and every path that does bumps revision —
  // so a plain effect is both sufficient and testable without mounting a
  // navigator.
  useEffect(() => {
    let cancelled = false;
    const current = today(now());
    const day = browsed ?? current;
    const browsing = day !== current;

    (async () => {
      try {
        const found = await store.onThisDay(monthOf(day), dayOf(day));
        if (cancelled) return;
        // onThisDay includes the current year. On today that is what was just
        // written, so drop it; on any other day it is the context being sought.
        const entries = found.filter((e) =>
          browsing ? e.date <= current : yearOf(e.date) < yearOf(current),
        );
        const missing = browsing && day < current && !entries.some((e) => e.date === day);
        const result: Loaded = { day, current, entries, fallback: null, missing };
        if (entries.length > 0 || browsing) {
          setLoaded(result);
          return;
        }

        // No anniversary at all — either the account isn't a year old yet, or
        // this exact month/day was never written in any year present. Walk
        // the ladder largest-first and show the first period with a real
        // entry, so there is still something interesting to see.
        for (const period of FALLBACK_PERIODS) {
          const candidate = addDays(current, -period.days);
          const found2 = await store.get(candidate);
          if (cancelled) return;
          if (found2 !== null) {
            setLoaded({ ...result, fallback: { entry: found2, label: period.label } });
            return;
          }
        }
        setLoaded(result);
      } catch (err) {
        if (!cancelled) void notify('Could not read your memories', (err as Error).message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [store, now, currentDay, revision, browsed]);

  const { day, current, entries, fallback, missing } = loaded;
  const browsing = day !== current;
  const earlier = stepYear(day, -1);
  const later = stepYear(day, 1);
  // Ages count from today, or from a day still to come.
  const ageFrom = yearOf(day > current ? day : current);

  const heading = (date: JournalDate) => {
    const age = ageFrom - yearOf(date);
    // The day on show, and anything from this year, reads better as a date.
    return date === day || age === 0
      ? displayDate(date)
      : `${yearOf(date)} — ${yearsAgoLabel(age)}`;
  };

  return (
    <View testID="memories-screen" style={styles.screen} {...swipe.panHandlers}>
      <View style={styles.header}>
        <IconButton testID="memories-prev" icon="chevron-left" onPress={() => step(-1)} />
        <View style={styles.headerText}>
          <Text testID="memories-date" variant="titleLarge">
            {displayDate(day)}
          </Text>
        </View>
        <IconButton testID="memories-next" icon="chevron-right" onPress={() => step(1)} />
      </View>
      <View style={styles.years}>
        <Button
          testID="memories-prev-year"
          compact
          icon="chevron-double-left"
          onPress={() => browse((from) => stepYear(from, -1))}
        >
          {String(yearOf(earlier))}
        </Button>
        {browsing && (
          <Button testID="memories-today" compact onPress={() => setBrowsed(null)}>
            Back to today
          </Button>
        )}
        <Button
          testID="memories-next-year"
          compact
          icon="chevron-double-right"
          contentStyle={styles.trailingIcon}
          disabled={later > current}
          onPress={() => browse((from) => stepYear(from, 1))}
        >
          {String(yearOf(later))}
        </Button>
      </View>

      <ScrollView contentContainerStyle={styles.list}>
        {missing && (
          <Button
            testID="memories-add"
            mode="contained-tonal"
            icon="plus"
            style={styles.add}
            onPress={() => openWrite(day)}
          >
            {`Add entry for ${displayDate(day)}`}
          </Button>
        )}
        {entries.length > 0 ? (
          entries.map((e) => (
            <TouchableRipple
              key={e.date}
              testID={`memories-item-${yearOf(e.date)}`}
              style={styles.item}
              onPress={() => openWrite(e.date)}
            >
              <View style={styles.itemContent}>
                <Text testID={`memories-heading-${yearOf(e.date)}`} variant="titleMedium" style={styles.heading}>
                  {heading(e.date)}
                </Text>
                <Text variant="bodyMedium">{e.body}</Text>
              </View>
            </TouchableRipple>
          ))
        ) : fallback !== null ? (
          <TouchableRipple
            testID="memories-fallback"
            style={styles.item}
            onPress={() => openWrite(fallback.entry.date)}
          >
            <View style={styles.itemContent}>
              <Text testID="memories-fallback-heading" variant="titleMedium" style={styles.heading}>
                {`${displayDate(fallback.entry.date)} — ${fallback.label}`}
              </Text>
              <Text variant="bodyMedium">{fallback.entry.body}</Text>
            </View>
          </TouchableRipple>
        ) : (
          <Text testID="memories-empty" variant="bodyLarge" style={styles.empty}>
            {browsing ? `Nothing written on ${displayDayMonth(day)}.` : emptyMemoriesText(day)}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.colors.background },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 12 },
    headerText: { flex: 1, alignItems: 'center' },
    years: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16 },
    trailingIcon: { flexDirection: 'row-reverse' },
    list: { padding: 16 },
    add: { marginBottom: 16 },
    empty: { color: theme.colors.onSurfaceVariant },
    item: {
      marginBottom: 16,
      borderRadius: theme.roundness * 3,
      backgroundColor: theme.colors.surfaceVariant,
      overflow: 'hidden',
    },
    itemContent: { padding: 16 },
    heading: { marginBottom: 4, color: theme.colors.primary },
  });
}
