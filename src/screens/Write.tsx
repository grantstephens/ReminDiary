import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { Button, IconButton, Text, TextInput } from 'react-native-paper';

import { useJournal } from '../JournalContext';
import {
  addDays,
  displayDate,
  toRfc3339Utc,
  today,
  type JournalDate,
} from '../domain/date';
import { plannedSave, shouldPromptForYesterday, trimBody } from '../domain/save';
import { confirm, notify } from '../platform/confirm';
import { onAppHidden } from '../platform/lifecycle';
import { getStreaksEnabled } from '../platform/streakPreference';
import { useTheme } from '../ThemeContext';
import type { Theme } from '../theme';

/** How long typing has to pause before the entry is written. */
const AUTOSAVE_MS = 1000;

/**
 * Write is the home screen: a date header with day-stepping arrows, the editor,
 * and a save button.
 *
 * The editor is a real TextInput, which on Android is a real EditText and on
 * the web is a real textarea. That is the entire reason this implementation
 * exists, so resist any temptation to wrap it in something clever. Paper's
 * TextInput is a themed decorator around that same native TextInput, not a
 * replacement for it, so this still holds - see the `render` prop it accepts
 * if that ever needs re-verifying.
 */
export function WriteScreen() {
  const { store, now, currentDay, revision, bump, guard, onSaved, openDate } = useJournal();
  const { theme } = useTheme();
  const styles = createStyles(theme);

  const [date, setDate] = useState<JournalDate>(() => today(now()));
  const [loaded, setLoaded] = useState('');
  const [text, setText] = useState('');
  const [exists, setExists] = useState(false);
  const [editing, setEditing] = useState(false);
  // True while an autosaved entry has not been announced to the other screens.
  const [autosaved, setAutosaved] = useState(false);
  const [yesterdayPromptDismissed, setYesterdayPromptDismissed] = useState(false);
  const hideDelay = useRef<ReturnType<typeof setTimeout> | null>(null);

  // On the web target, tapping the Save button blurs the still-focused
  // editor synchronously before the button's own press event fires - a
  // standard DOM race (mousedown blurs the old focus target before its own
  // click lands). Hiding on blur immediately would unmount the button
  // mid-tap and swallow that press, so the hide is deferred briefly; a
  // refocus within that window (startEditing) cancels it.
  const startEditing = useCallback(() => {
    if (hideDelay.current !== null) {
      clearTimeout(hideDelay.current);
      hideDelay.current = null;
    }
    setEditing(true);
  }, []);
  const stopEditing = useCallback(() => {
    hideDelay.current = setTimeout(() => {
      setEditing(false);
      hideDelay.current = null;
    }, 150);
  }, []);
  useEffect(
    () => () => {
      if (hideDelay.current !== null) clearTimeout(hideDelay.current);
    },
    [],
  );

  const isToday = date === today(now());
  const dirty = text !== loaded;

  // The date most recently asked for, which runs ahead of `date` while a read
  // is in flight. Reads and re-renders interleave on a real database, so only
  // the latest read may fill the editor, and a reload must ask for this date
  // rather than the one still on screen.
  const wanted = useRef(date);
  const latestRead = useRef(0);

  /** show loads d into the editor, replacing whatever was there. */
  const show = useCallback(
    async (d: JournalDate) => {
      wanted.current = d;
      const read = ++latestRead.current;
      try {
        const entry = await store.get(d);
        if (read !== latestRead.current) return;
        setDate(d);
        setExists(entry !== null);
        setLoaded(entry?.body ?? '');
        setText(entry?.body ?? '');
        setAutosaved(false);
      } catch (err) {
        await notify('Could not read that day', (err as Error).message);
      }
    },
    [store],
  );

  // Reload on mount, and whenever an import has replaced what is underneath us.
  useEffect(() => {
    void show(wanted.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  // A new day began while the app was away. Move on from what was "today" to
  // the real one, but leave a day the user stepped back to, or unsaved text.
  const lastDay = useRef(currentDay);
  useEffect(() => {
    const previous = lastDay.current;
    lastDay.current = currentDay;
    if (currentDay !== previous && wanted.current === previous && !dirty) void show(currentDay);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDay]);

  /** write stores the editor text as the entry for `date`, returning what it stored. */
  const write = useCallback(async () => {
    const body = trimBody(text);
    const stamp = toRfc3339Utc(now());
    const existing = await store.get(date);
    await store.put({
      date,
      body,
      // created is set once and preserved by every later edit.
      created: existing?.created ?? stamp,
      updated: stamp,
    });
    return body;
  }, [store, date, text, now]);

  /**
   * persist writes the entry, syncs local state to match and tells the other
   * screens. Shared by the explicit Save button and every silent-save path
   * below, so a failed write behaves identically wherever it happens.
   */
  const persist = useCallback(async () => {
    const body = await write();
    setLoaded(body);
    setText(body);
    setExists(true);
    setAutosaved(false);
    bump();
  }, [write, bump]);

  // Write during pauses too, so a crash, a flat battery or a closed tab costs
  // the last moment of typing rather than the whole entry. The editor is left
  // exactly as typed and the other screens hear about it on the way out (see
  // silentSave). A cleared box is left alone: deleting stays explicit.
  useEffect(() => {
    if (!dirty || plannedSave(text, exists) !== 'write') return;
    const timer = setTimeout(async () => {
      try {
        const body = await write();
        if (wanted.current !== date) return;
        setLoaded(body);
        setExists(true);
        setAutosaved(true);
      } catch {
        // Still unsaved, so leaving the entry retries and reports the failure.
      }
    }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, date, dirty]);

  /**
   * silentSave is what leaving the current entry without pressing Save does -
   * on a tab switch, a date step, or the app backgrounding. Non-empty edits
   * are written; a cleared box is never treated as a delete (that stays an
   * explicit, confirmed action in save() below), so it just reverts to what
   * was last saved instead. Resolves false only when persisting failed, so a
   * tab switch or date step can stay put rather than lose the unsaved text.
   */
  const silentSave = useCallback(async (): Promise<boolean> => {
    // Nothing to write: saving anyway would restamp `updated` on every entry
    // that happened to be open when the app went to the background.
    if (!dirty && !autosaved) return true;
    const action = plannedSave(text, exists);
    if (action === 'noop') return true;
    if (action === 'delete' || !dirty) {
      // Nothing left to write, only an autosave to announce.
      if (dirty) setText(loaded);
      if (autosaved) {
        setAutosaved(false);
        bump();
      }
      return true;
    }
    try {
      await persist();
      return true;
    } catch (err) {
      await notify('Could not save that entry', (err as Error).message);
      return false;
    }
  }, [dirty, autosaved, text, exists, loaded, persist, bump]);

  // While there are unsaved or unannounced edits, the navigator saves silently
  // before letting a tab press through, rather than asking.
  useEffect(() => {
    if (!dirty && !autosaved) {
      guard.current = null;
      return;
    }
    guard.current = silentSave;
    return () => {
      guard.current = null;
    };
  }, [dirty, autosaved, guard, silentSave]);

  // The same silent save runs when the app is about to leave the foreground,
  // so backgrounding or closing it never loses what was being written.
  //
  // silentSave gets a new identity every keystroke (it closes over `text`
  // via persist), so subscribing with it as a direct effect dependency would
  // tear down and re-add the underlying native listener on every character
  // typed. The ref keeps the subscription itself mount-once while still
  // always calling the latest silentSave.
  const latestSilentSave = useRef(silentSave);
  useEffect(() => {
    latestSilentSave.current = silentSave;
  }, [silentSave]);
  useEffect(() => onAppHidden(() => void latestSilentSave.current()), []);

  /**
   * goTo silently saves any unsaved edits to the current entry, the same rule
   * as leaving via a tab switch, then loads `target`. Shared by the date-step
   * arrows and by Memories asking to open a specific date for editing.
   */
  const goTo = useCallback(
    async (target: JournalDate) => {
      if (!(await silentSave())) return;
      await show(target);
    },
    [silentSave, show],
  );

  const step = async (days: number) => {
    const target = addDays(date, days);
    if (target > today(now())) return; // future-dated entries are out of scope
    await goTo(target);
  };

  // Memories tapping an entry sets openDate on the shared context; a fresh
  // object every call (see JournalContext) so this fires even for a repeat
  // request of the same date.
  useEffect(() => {
    if (openDate === null) return;
    void goTo(openDate.date);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDate]);

  const save = async () => {
    const action = plannedSave(text, exists);
    if (action === 'noop') return;

    if (action === 'delete') {
      const remove = await confirm(
        'Delete this entry?',
        `Saving an empty entry for ${displayDate(date)} deletes it.`,
      );
      if (!remove) return;
      try {
        await store.delete(date);
      } catch (err) {
        await notify('Could not delete that entry', (err as Error).message);
        return;
      }
      setLoaded('');
      setText('');
      setExists(false);
      setAutosaved(false);
      bump();
      guard.current = null;
      onSaved(date);
      return;
    }

    try {
      await persist();
    } catch (err) {
      await notify('Could not save that entry', (err as Error).message);
      return;
    }

    // Streak-protection prompt: saving today while yesterday is blank is the
    // moment the streak rule breaks, so offer to backfill before showing Memories.
    // Skipped entirely when the user has turned streaks off in Settings.
    if (isToday && !yesterdayPromptDismissed && (await getStreaksEnabled())) {
      const yesterday = addDays(date, -1);
      const yesterdayEntry = await store.get(yesterday);
      if (
        shouldPromptForYesterday(
          date,
          today(now()),
          yesterdayEntry !== null,
        )
      ) {
        const writeYesterday = await confirm(
          "Write yesterday's entry?",
          `You didn't write anything for ${displayDate(yesterday)}. Add it now to keep your streak?`,
        );
        if (writeYesterday) {
          guard.current = null;
          await show(yesterday);
          return;
        }
        setYesterdayPromptDismissed(true);
      }
    }

    // The soft gate: writing today pays out immediately by revealing Memories,
    // which was reachable all along. The screen announces; the app decides.
    guard.current = null;
    onSaved(date);
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      // 'undefined' on Android is only a no-op-and-that's-fine when the OS
      // itself resizes the window for the keyboard (android:windowSoftInputMode
      // set via a native build). Under Expo Go there is no such build, so
      // Android needs 'height' just as much as iOS needs 'padding'.
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={styles.header}>
        <IconButton testID="write-prev" icon="chevron-left" onPress={() => void step(-1)} />
        <View style={styles.headerText}>
          <Text testID="write-header" variant="titleLarge">
            {displayDate(date)}
          </Text>
          <Text
            testID="write-badge"
            variant="labelMedium"
            style={[styles.badge, isToday && { color: theme.colors.primary }]}
          >
            {isToday ? 'today' : ''}
          </Text>
        </View>
        <IconButton
          testID="write-next"
          icon="chevron-right"
          disabled={isToday}
          onPress={() => void step(1)}
        />
      </View>

      <TextInput
        testID="write-body"
        style={styles.body}
        mode="flat"
        underlineColor="transparent"
        activeUnderlineColor="transparent"
        value={text}
        onChangeText={setText}
        onFocus={startEditing}
        onBlur={stopEditing}
        placeholder="Today..."
        multiline
        textAlignVertical="top"
      />

      {editing && (
        // Only shown while the keyboard is up (the tab bar's own place while
        // typing, per tabBarHideOnKeyboard in App.tsx) - it always reads the
        // same thing regardless of what save() will actually do; the delete
        // confirmation dialog is what explains that specific case.
        <Button testID="write-save" mode="contained" onPress={() => void save()} style={styles.save}>
          Take Me to Memories →
        </Button>
      )}
    </KeyboardAvoidingView>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, padding: 12, backgroundColor: theme.colors.background },
    header: { flexDirection: 'row', alignItems: 'center' },
    headerText: { flex: 1, alignItems: 'center' },
    badge: { minHeight: 18 },
    body: { flex: 1, marginVertical: 12, backgroundColor: 'transparent' },
    save: { marginHorizontal: 4, marginBottom: 4 },
  });
}
