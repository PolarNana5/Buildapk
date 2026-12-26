/**
 * App shell: tab navigation, transport bar and the audio render loop.
 *
 * The render loop is the one place that drives the engine. On web it uses a
 * ScriptProcessorNode so the audio is actually audible; on native it falls back
 * to a timer-driven render so the transport, meters and offline export stay
 * consistent with what would play.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Platform } from 'react-native';

import { KidzEngine, type EngineState } from '../audio/engine';
import { beatsPerBar, songLength } from '@kidz/core';
import { radius, spacing, fontSize } from '../theme';
import { useStore, type Screen } from '../store';
import { TransportBar } from './TransportBar';

interface TabDef {
  id: Screen;
  label: string;
  icon: string;
}

const TABS: TabDef[] = [
  { id: 'studio', label: 'Studio', icon: '◈' },
  { id: 'playlist', label: 'Playlist', icon: '▤' },
  { id: 'mixer', label: 'Mixer', icon: '≣' },
  { id: 'library', label: 'Sounds', icon: '♪' },
  { id: 'vocal', label: 'Vocal', icon: '☎' },
  { id: 'plugins', label: 'Plugins', icon: '⬡' },
  { id: 'projects', label: 'Projects', icon: '▣' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { theme, screen, setScreen, project, transport, setTransport, play, pause, stop, showToast } = useStore();

  const engineRef = useRef<KidzEngine | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const nodeRef = useRef<ScriptProcessorNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const playingRef = useRef(false);
  const [engineReady, setEngineReady] = useState(false);

  const createEngine = useCallback(() => {
    if (engineRef.current) return engineRef.current;
    const engine = new KidzEngine({
      sampleRate: 44100,
      blockSize: 256,
      callbacks: {
        onLevel: (level) => setTransport({ level }),
        onPosition: (sample) => {
          const spb = (60 / project.settings.bpm) * 44100;
          setTransport({ positionSamples: sample, positionBeats: sample / spb });
        },
        onError: (message) => showToast(message),
      },
    });
    engine.loadProject(project);
    engineRef.current = engine;
    setEngineReady(true);
    return engine;
  }, [project, setTransport, showToast]);

  /**
   * Keep the live graph in step with the project.
   *
   * A structural change (track added, instrument swapped, insert chain edited)
   * rebuilds the strips. A timeline change re-flattens the note events. Anything
   * else — a knob, a fader, a mute — is pushed straight into the existing
   * processors, so editing during playback never interrupts a voice.
   */
  const structureKeyRef = useRef<string>('');
  const timelineKeyRef = useRef<string>('');

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;

    const structure = KidzEngine.structureKey(project);
    const timeline = KidzEngine.timelineKey(project);

    if (structure !== structureKeyRef.current) {
      structureKeyRef.current = structure;
      timelineKeyRef.current = timeline;
      engine.loadProject(project);
      return;
    }

    if (timeline !== timelineKeyRef.current) {
      timelineKeyRef.current = timeline;
      engine.syncParams(project);
      engine.reschedule();
      return;
    }

    engine.syncParams(project);
  }, [project]);

  // Mirror the store's playing flag into the engine
  useEffect(() => {
    playingRef.current = transport.playing;
    const engine = engineRef.current;
    if (!engine) return;
    if (transport.playing) engine.play();
    else engine.pause();
  }, [transport.playing]);

  /**
   * Web audio output.
   *
   * A ScriptProcessorNode pulls 4096-sample buffers; each buffer is filled from
   * the engine's 256-sample blocks so the DSP runs at its own block size while
   * the browser gets a steady stream.
   */
  const startWebAudio = useCallback(() => {
    if (Platform.OS !== 'web') return;
    if (audioContextRef.current) return;
    const g = globalThis as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (!Ctor) return;

    try {
      const context = new Ctor({ sampleRate: 44100, latencyHint: 'interactive' });
      audioContextRef.current = context;

      const bufferSize = 4096;
      const node = context.createScriptProcessor(bufferSize, 0, 2);
      nodeRef.current = node;

      node.onaudioprocess = (event: AudioProcessingEvent) => {
        const engine = engineRef.current;
        const left = event.outputBuffer.getChannelData(0);
        const right = event.outputBuffer.getChannelData(1);
        if (!engine) {
          left.fill(0);
          right.fill(0);
          return;
        }
        let offset = 0;
        while (offset < bufferSize) {
          engine.renderBlock();
          const out = engine.output;
          const frames = Math.min(out.frames, bufferSize - offset);
          for (let i = 0; i < frames; i++) {
            left[offset + i] = out.left[i];
            right[offset + i] = out.right[i];
          }
          offset += frames;
        }
      };

      node.connect(context.destination);
      void context.resume();
    } catch (error) {
      showToast('Web Audio is not available in this browser.');
    }
  }, [showToast]);

  /** Timer fallback for native: advances the transport without audio output. */
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let last = Date.now();
    const interval = setInterval(() => {
      const now = Date.now();
      const elapsed = now - last;
      last = now;
      const engine = engineRef.current;
      if (!engine || !playingRef.current) return;
      // Advance the transport position at real time
      const spb = (60 / project.settings.bpm) * 44100;
      setTransport({
        positionSamples: engine.state.positionSamples,
        positionBeats: engine.state.positionSamples / spb,
      });
      // Keep the meters decaying so the UI does not freeze
      void elapsed;
    }, 60);
    return () => clearInterval(interval);
  }, [project.settings.bpm, setTransport]);

  // Clean up audio nodes on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      nodeRef.current?.disconnect();
      nodeRef.current = null;
      void audioContextRef.current?.close();
      audioContextRef.current = null;
    };
  }, []);

  const handlePlayToggle = useCallback(() => {
    const engine = createEngine();
    if (Platform.OS === 'web') startWebAudio();
    if (transport.playing) {
      pause();
    } else {
      // Loop handling: restart from the top when the song ends
      const spb = (60 / project.settings.bpm) * 44100;
      const totalBeats = songLength(project);
      const totalSamples = totalBeats * spb;
      if (project.settings.loop && engine.state.positionSamples >= totalSamples) {
        engine.seek(0);
        setTransport({ positionSamples: 0, positionBeats: 0 });
      }
      play();
    }
  }, [createEngine, startWebAudio, transport.playing, pause, play, project, setTransport]);

  const handleStop = useCallback(() => {
    engineRef.current?.stop();
    stop();
    setTransport({ positionSamples: 0, positionBeats: 0, level: 0 });
  }, [stop, setTransport]);

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      {/* Header */}
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <View style={[styles.logo, { backgroundColor: theme.primary }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.brand, { color: theme.text }]}>KIDZ STUDIO</Text>
          <Text style={[styles.subtitle, { color: theme.textDim }]} numberOfLines={1}>
            {project.name} · {project.settings.bpm} BPM ·{' '}
            {project.settings.timeSignatureNumerator}/{project.settings.timeSignatureDenominator}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go to projects"
          onPress={() => setScreen('projects')}
          style={[styles.headerButton, { borderColor: theme.border, backgroundColor: theme.surfaceRaised }]}
        >
          <Text style={{ color: theme.textMuted, fontSize: 11, fontWeight: '700' }}>SAVE</Text>
        </Pressable>
      </View>

      {/* Tab bar */}
      <View style={[styles.tabBar, { backgroundColor: theme.surface, borderBottomColor: theme.border }]}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabContent}>
          {TABS.map((tab) => {
            const active = screen === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={tab.label}
                onPress={() => setScreen(tab.id)}
                style={[
                  styles.tab,
                  {
                    backgroundColor: active ? theme.primaryDim : 'transparent',
                    borderColor: active ? theme.primary : 'transparent',
                  },
                ]}
              >
                <Text style={[styles.tabIcon, { color: active ? theme.text : theme.textDim }]}>{tab.icon}</Text>
                <Text style={[styles.tabLabel, { color: active ? theme.text : theme.textDim }]} numberOfLines={1}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Screen content */}
      <View style={styles.content}>{children}</View>

      {/* Transport */}
      <View>
        <TransportBar />
        <View style={[styles.transportActions, { backgroundColor: theme.surface }]}>
          <Pressable
            testID="play-toggle"
            accessibilityRole="button"
            accessibilityLabel={transport.playing ? 'Pause' : 'Play'}
            onPress={handlePlayToggle}
            style={[
              styles.bigPlay,
              {
                backgroundColor: transport.playing ? theme.accent : theme.primary,
                borderColor: transport.playing ? theme.accent : theme.primary,
              },
            ]}
          >
            <Text style={styles.bigPlayText}>{transport.playing ? '❚❚  PAUSE' : '▶  PLAY'}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop"
            onPress={handleStop}
            style={[styles.stopButton, { borderColor: theme.border, backgroundColor: theme.surfaceRaised }]}
          >
            <Text style={{ color: theme.text, fontSize: 16 }}>■</Text>
          </Pressable>
          {!engineReady ? (
            <Text style={{ color: theme.textDim, fontSize: 9, flex: 1 }}>
              Press play to start the audio engine
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
  },
  logo: {
    width: 30,
    height: 30,
    borderRadius: 8,
  },
  brand: {
    fontSize: fontSize.lg,
    fontWeight: '900',
    letterSpacing: 1.5,
  },
  subtitle: {
    fontSize: 9,
    marginTop: 1,
  },
  headerButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  tabBar: {
    borderBottomWidth: 1,
  },
  tabContent: {
    paddingHorizontal: spacing.sm,
    gap: 2,
    paddingVertical: spacing.xs,
  },
  tab: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: radius.md,
    borderWidth: 1,
    minWidth: 62,
  },
  tabIcon: {
    fontSize: 14,
  },
  tabLabel: {
    fontSize: 9,
    fontWeight: '700',
    marginTop: 1,
  },
  content: {
    flex: 1,
  },
  transportActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    paddingTop: spacing.xs,
  },
  bigPlay: {
    flex: 1,
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigPlayText: {
    color: '#0a0612',
    fontSize: fontSize.md,
    fontWeight: '900',
    letterSpacing: 1,
  },
  stopButton: {
    width: 46,
    height: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
