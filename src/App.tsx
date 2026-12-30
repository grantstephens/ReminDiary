import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import {
  DarkTheme as NavigationDarkTheme,
  DefaultTheme as NavigationDefaultTheme,
  NavigationContainer,
  createNavigationContainerRef,
} from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Text,
  adaptNavigationTheme,
} from 'react-native-paper';

import { JournalProvider, useJournal } from './JournalContext';
import type { UnsavedGuard } from './JournalContext';
import type { Store } from './domain/store';
import { trackScreenView } from './platform/analytics';
import { openStore } from './storage/openStore';
import { MemoriesScreen } from './screens/Memories';
import { SettingsScreen } from './screens/Settings';
import { WriteScreen } from './screens/Write';
import { darkTheme, lightTheme } from './palette';
import { ThemeProvider, useTheme } from './ThemeContext';
import type { Theme } from './theme';

/**
 * navigationThemes adapts the brand Paper palettes (./palette) to react-navigation's own
 * Theme shape via Paper's own helper, so the navigator's chrome (background,
 * the focused-route color) matches the same Material palette everything
 * else on screen uses. Built once for both modes; AppInner picks a side by
 * `theme.dark`, since our ThemeContext only ever resolves to the brand
 * lightTheme or darkTheme from ./palette, never a tinted variant.
 */
const { LightTheme: NavLightTheme, DarkTheme: NavDarkTheme } = adaptNavigationTheme({
  reactNavigationLight: NavigationDefaultTheme,
  reactNavigationDark: NavigationDarkTheme,
  materialLight: lightTheme,
  materialDark: darkTheme,
});

export type TabName = 'Write' | 'Memories' | 'Settings';

const Tab = createBottomTabNavigator();

/**
 * react-navigation's default bar is 49 high, which the 32-high icon pill, the
 * label under it and the item padding overflow, cutting the label in half.
 */
const TAB_BAR_HEIGHT = 64;

const TAB_ICONS: Record<TabName, keyof typeof MaterialCommunityIcons.glyphMap> = {
  Write: 'pencil-outline',
  Memories: 'book-outline',
  Settings: 'cog-outline',
};

/**
 * Screens render with headerShown: false, so nothing else pads the status bar
 * / camera-cutout area away from a screen's own content.
 */
function withTopInset<P extends object>(Screen: React.ComponentType<P>) {
  return function ScreenWithTopInset(props: P) {
    const { theme } = useTheme();
    return (
      <SafeAreaView
        edges={['top']}
        style={[styles.safeArea, { backgroundColor: theme.colors.background }]}
      >
        <Screen {...props} />
      </SafeAreaView>
    );
  };
}

/**
 * A ref rather than useNavigation, because the provider that carries onSaved is
 * rendered above the navigator and so has no navigation object to read.
 */
const navigationRef = createNavigationContainerRef<Record<TabName, undefined>>();

export default function App() {
  return (
    <ThemeProvider>
      <AppInner />
    </ThemeProvider>
  );
}

/**
 * Split from App so it can call useTheme() - the provider it needs has to be
 * an ancestor, not itself.
 */
function AppInner() {
  const { theme } = useTheme();
  const [store, setStore] = useState<Store | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    openStore().then(
      (opened) => {
        if (cancelled) {
          // .catch, not void: void discards the value, not the rejection, and
          // an unhandled rejection here would be a crash on a fast unmount.
          opened.close().catch(() => {});
          return;
        }
        setStore(opened);
      },
      (err: unknown) => {
        if (!cancelled) setFailure(err as Error);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Injected once so it is a stable reference; tests replace the whole
  // provider rather than this function.
  const now = useMemo(() => () => new Date(), []);

  const statusBarStyle = theme.dark ? 'light' : 'dark';

  if (failure !== null) {
    return (
      <>
        <StatusBar style={statusBarStyle} />
        <ErrorScreen error={failure} theme={theme} />
      </>
    );
  }
  if (store === null) {
    return (
      <>
        <StatusBar style={statusBarStyle} />
        <View style={[styles.centre, { backgroundColor: theme.colors.background }]}>
          <ActivityIndicator color={theme.colors.primary} />
        </View>
      </>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={statusBarStyle} />
      <JournalProvider store={store} now={now} onSaved={revealMemories} onOpenWrite={openWrite}>
        <NavigationContainer
          ref={navigationRef}
          theme={theme.dark ? NavDarkTheme : NavLightTheme}
          onReady={reportInitialScreen}
          onStateChange={handleStateChange}
        >
          <Tabs />
        </NavigationContainer>
      </JournalProvider>
    </SafeAreaProvider>
  );
}

/**
 * revealMemories is the soft gate: writing today pays out immediately by
 * showing what you wrote on this day in previous years.
 */
function revealMemories() {
  if (navigationRef.isReady()) navigationRef.navigate('Memories');
}

/**
 * openWrite is the reverse trip: Memories tapping an entry switches back to
 * Write, which separately picks up the requested date from JournalContext's
 * openDate.
 */
function openWrite() {
  if (navigationRef.isReady()) navigationRef.navigate('Write');
}

/**
 * reportInitialScreen covers the one gap onStateChange leaves: react-navigation
 * does not fire it for the very first route, only for changes after that, so
 * the initial tab (always Write) would otherwise never be reported.
 */
function reportInitialScreen() {
  if (!navigationRef.isReady()) return;
  const route = navigationRef.getCurrentRoute();
  if (route) void trackScreenView(route.name);
}

/** The subset of react-navigation's state handleStateChange needs. */
interface TabNavigationState {
  index: number;
  routes: { name: string }[];
}

/**
 * handleStateChange reports the currently focused tab as a screen view.
 * Exported and tested directly, same reasoning as handleTabPress: the real
 * thing only fires from a mounted NavigationContainer's onStateChange prop.
 * There is no nested navigator here (Tabs is the whole tree), so the focused
 * route is always state.routes[state.index] - no recursive walk needed.
 */
export function handleStateChange(state: TabNavigationState | undefined): void {
  if (!state) return;
  const route = state.routes[state.index];
  if (route) void trackScreenView(route.name);
}

/** The subset of a navigation object handleTabPress needs. */
interface TabNavigation {
  isFocused(): boolean;
  navigate(name: string): void;
}

/**
 * handleTabPress decides whether a tab press may proceed.
 *
 * Exported and given an explicit signature purely so it can be tested: inline
 * inside screenListeners it is unreachable without mounting a whole navigator,
 * and it is the trickiest logic in this file - it could be inverted or dead
 * and the shell's smoke tests would not notice.
 */
export function handleTabPress(
  guard: React.MutableRefObject<UnsavedGuard | null>,
  e: { preventDefault: () => void },
  navigation: TabNavigation,
  routeName: string,
): void {
  const check = guard.current;
  // Nothing unsaved, or the user pressed the tab they are already on.
  if (check === null || navigation.isFocused()) return;
  e.preventDefault();
  void check().then((mayLeave) => {
    if (mayLeave) {
      // Deliberately does NOT clear guard.current. The guard reflects "Write
      // is holding unsaved edits", which navigating away does not change -
      // Write's own effect disarms it when the editor stops being dirty.
      // Clearing it here made the prompt one-shot: after a single confirmed
      // discard every later tab press navigated away in silence.
      navigation.navigate(routeName);
    }
  });
}

/**
 * Tabs is separate from App so it can call useJournal — the guard ref it needs
 * lives in the provider App renders.
 */
function Tabs() {
  const { guard } = useJournal();
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Tab.Navigator
      // Bottom placement keeps the tabs thumb-reachable on a phone, and
      // unobtrusive in a browser.
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: theme.colors.onSecondaryContainer,
        tabBarInactiveTintColor: theme.colors.onSurfaceVariant,
        tabBarStyle: {
          backgroundColor: theme.colors.elevation.level2,
          borderTopWidth: 0,
          // A fixed height replaces the default, bottom inset included.
          height: TAB_BAR_HEIGHT + insets.bottom,
        },
        tabBarLabelStyle: theme.fonts.labelMedium,
        // react-navigation's Material tab item wraps icon+label in
        // overflow:'hidden' (to clip the Android ripple) and only reserves a
        // 24x24 box for the icon - a pill wider than that got silently
        // clipped away entirely. tabBarIconStyle grows the reserved box so
        // the pill has room; styles.tabIndicator fills it rather than
        // padding past it.
        tabBarIconStyle: styles.tabIconSlot,
        tabBarIcon: ({ focused, color, size }) => (
          <View
            style={[
              styles.tabIndicator,
              focused && { backgroundColor: theme.colors.secondaryContainer },
            ]}
          >
            <MaterialCommunityIcons name={TAB_ICONS[route.name as TabName]} color={color} size={size} />
          </View>
        ),
        // Otherwise the keyboard just sits on top of the tab bar rather than
        // the bar making room for it.
        tabBarHideOnKeyboard: true,
      })}
      screenListeners={({ navigation, route }) => ({
        tabPress: (e: { preventDefault: () => void }) => {
          handleTabPress(guard, e, navigation, route.name);
        },
      })}
    >
      <Tab.Screen
        name="Write"
        component={withTopInset(WriteScreen)}
        options={{ tabBarButtonTestID: 'tab-Write' }}
      />
      <Tab.Screen
        name="Memories"
        component={withTopInset(MemoriesScreen)}
        options={{ tabBarButtonTestID: 'tab-Memories' }}
      />
      <Tab.Screen
        name="Settings"
        component={withTopInset(SettingsScreen)}
        options={{ tabBarButtonTestID: 'tab-Settings' }}
      />
    </Tab.Navigator>
  );
}

function ErrorScreen({ error, theme }: { error: Error; theme: Theme }) {
  return (
    <View style={[styles.centre, { backgroundColor: theme.colors.background }]}>
      <Text variant="titleLarge" style={styles.errorTitle}>
        Could not open your journal
      </Text>
      <Text variant="bodyMedium" style={styles.errorBody}>
        {error.message}
      </Text>
      <Text variant="bodyMedium" style={[styles.errorBody, { color: theme.colors.onSurfaceVariant }]}>
        Your entries are still on this device. Restarting the app is usually enough.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  centre: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  errorTitle: { marginBottom: 12, textAlign: 'center' },
  errorBody: { textAlign: 'center', marginBottom: 8 },
  tabIconSlot: { width: 64, height: 32 },
  tabIndicator: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
  },
});
