/**
 * Sign-in gate.
 *
 * The app works entirely offline with a local project, but saving to the cloud
 * needs an account, so this screen sits in front of the shell until a session
 * exists. Signing out returns here.
 */
import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useStore } from '../store';
import { Button, Divider, Spacer, TextField } from '../components/ui';

type Mode = 'signin' | 'signup';

export function AuthScreen() {
  const { theme, authError, signIn, signUp, clearAuthError } = useStore();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);

  const isSignup = mode === 'signup';
  const canSubmit =
    email.includes('@') && password.length >= 6 && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (isSignup) {
        await signUp(email, password, displayName);
      } else {
        await signIn(email, password);
      }
    } finally {
      setBusy(false);
    }
  };

  const switchMode = () => {
    setMode(isSignup ? 'signin' : 'signup');
    clearAuthError();
  };

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: theme.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandRow}>
          <View style={[styles.mark, { backgroundColor: theme.primary }]} />
          <Text style={[styles.brand, { color: theme.text }]}>KIDZ STUDIO</Text>
        </View>
        <Text style={[styles.tagline, { color: theme.textMuted }]}>
          {isSignup
            ? 'Create an account to save your beats to the cloud.'
            : 'Sign in to open your saved projects.'}
        </Text>

        <Spacer size={28} />

        {isSignup ? (
          <>
            <TextField
              label="Display name"
              value={displayName}
              onChangeText={setDisplayName}
              placeholder="Producer name"
              autoCapitalize="words"
            />
            <Spacer size={14} />
          </>
        ) : null}

        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="you@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Spacer size={14} />

        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          placeholder="At least 6 characters"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />

        {authError ? (
          <Text style={[styles.error, { color: theme.danger }]}>{authError}</Text>
        ) : null}

        <Spacer size={22} />

        <Button
          label={busy ? 'Working…' : isSignup ? 'Create account' : 'Sign in'}
          variant="primary"
          onPress={submit}
          disabled={!canSubmit}
        />

        <Spacer size={18} />
        <Divider />
        <Spacer size={14} />

        <View style={styles.switchRow}>
          <Text style={{ color: theme.textMuted, fontSize: 13 }}>
            {isSignup ? 'Already have an account?' : 'No account yet?'}
          </Text>
          <Text
            onPress={switchMode}
            style={[styles.switchLink, { color: theme.primary }]}
          >
            {isSignup ? 'Sign in' : 'Create one'}
          </Text>
        </View>

        <Spacer size={26} />

        <Text style={[styles.note, { color: theme.textDim }]}>
          Your projects are private. Each account can only read its own data —
          enforced by row level security, not by the app.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 48,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  mark: {
    width: 14,
    height: 26,
    borderRadius: 3,
  },
  brand: {
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: 2,
  },
  tagline: {
    marginTop: 10,
    fontSize: 14,
    lineHeight: 20,
  },
  error: {
    marginTop: 14,
    fontSize: 13,
    lineHeight: 18,
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  switchLink: {
    fontSize: 13,
    fontWeight: '700',
  },
  note: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
});
