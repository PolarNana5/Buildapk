/**
 * Application root.
 *
 * The store owns navigation, so this is a single component tree rather than a
 * router: the tab bar sets `screen`, and `ScreenRouter` renders the matching
 * panel. Keeping one tree means the audio engine is never unmounted when the
 * user switches screens.
 */
import React from 'react';
import { StatusBar } from 'expo-status-bar';
import { View, Text, StyleSheet } from 'react-native';

import { StoreProvider, useStore } from './store';
import { AppShell } from './components/AppShell';
import { StudioScreen } from './screens/StudioScreen';
import { Playlist } from './components/Playlist';
import { Mixer } from './components/Mixer';
import { LibraryScreen } from './screens/LibraryScreen';
import { VocalScreen } from './screens/VocalScreen';
import { PluginsScreen } from './screens/PluginsScreen';
import { ProjectsScreen } from './screens/ProjectsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { AuthScreen } from './screens/AuthScreen';

/** Renders the panel the tab bar selected. */
function ScreenRouter() {
  const { screen } = useStore();
  switch (screen) {
    case 'playlist':
      return <Playlist />;
    case 'mixer':
      return <Mixer />;
    case 'library':
      return <LibraryScreen />;
    case 'vocal':
      return <VocalScreen />;
    case 'plugins':
      return <PluginsScreen />;
    case 'projects':
      return <ProjectsScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'studio':
    case 'pianoroll':
    case 'drums':
    default:
      return <StudioScreen />;
  }
}

/** Toast overlay, shown above every panel. */
function ToastLayer() {
  const { toast, theme } = useStore();
  if (!toast) return null;
  return (
    <View pointerEvents="none" style={styles.toastWrap}>
      <View style={[styles.toast, { backgroundColor: theme.surfaceRaised, borderColor: theme.primary }]}>
        <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>{toast}</Text>
      </View>
    </View>
  );
}

/**
 * Chooses between the sign-in gate and the studio.
 *
 * The store is mounted first because the gate itself reads the session from it.
 * Nothing audio-related is created until the shell renders, so signing in
 * before the engine exists is free.
 */
function SessionGate() {
  const { auth, theme } = useStore();

  if (auth.status === 'loading') {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <Text style={{ color: theme.textMuted, fontSize: 13, letterSpacing: 2 }}>
          KIDZ STUDIO
        </Text>
      </View>
    );
  }

  if (auth.status === 'signedOut') {
    return <AuthScreen />;
  }

  return (
    <AppShell>
      <ScreenRouter />
    </AppShell>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <StatusBar style="light" />
      <SessionGate />
      <ToastLayer />
    </StoreProvider>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toastWrap: {
    position: 'absolute',
    bottom: 130,
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingHorizontal: 24,
    zIndex: 100,
  },
  toast: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    maxWidth: '100%',
  },
});
