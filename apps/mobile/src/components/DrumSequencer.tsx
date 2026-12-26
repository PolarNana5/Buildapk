/**
 * Drum Machine / Step Sequencer.
 *
 * A real 16-step (or longer) grid per kit slot. Tapping a step toggles it,
 * dragging paints, and the velocity, roll, offset and length of each hit are
 * editable. Every change is written into the pattern and rendered by the DSP
 * engine through the drum instrument.
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  PanResponder,
} from 'react-native';

import { createLane, ensureLanes, type Pattern, type DrumStep } from '@kidz/core';

import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Panel, Row, Spacer, TextField } from './ui';

/** The default kit, matching the drum machine instrument's slots. */
export const DEFAULT_KIT = [
  { name: 'Kick', color: '#f43f5e' },
  { name: 'Snare', color: '#f97316' },
  { name: 'Clap', color: '#eab308' },
  { name: 'Closed Hat', color: '#22c55e' },
  { name: 'Open Hat', color: '#14b8a6' },
  { name: '808', color: '#06b6d4' },
  { name: 'Tom', color: '#6366f1' },
  { name: 'Crash', color: '#a855f7' },
  { name: 'Perc', color: '#ec4899' },
  { name: 'Foley', color: '#8b5cf6' },
];

const STEP_HEIGHT = 30;

interface DragPaint {
  painting: boolean;
  value: number;
  lastIndex: number;
}

export function DrumSequencer({ pattern }: { pattern: Pattern }) {
  const { theme, update, showToast } = useStore();
  const [stepCount, setStepCount] = useState(() =>
    Math.max(16, pattern.lanes[0]?.steps.length ?? 16),
  );
  const [velocity, setVelocity] = useState(0.9);
  const [selectedLane, setSelectedLane] = useState(0);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [rollValue, setRollValue] = useState('2');
  const [offsetValue, setOffsetValue] = useState('0');
  const [lengthValue, setLengthValue] = useState('90');
  const paint = useRef<DragPaint>({ painting: false, value: 0.9, lastIndex: -1 });

  const lanes = useMemo(
    () => ensureLanes(pattern, DEFAULT_KIT.length, stepCount).lanes,
    [pattern, stepCount],
  );

  const commitLanes = (nextLanes: Pattern['lanes'], coalesce = false) => {
    update((draft) => {
      const target = draft.patterns.find((p) => p.id === pattern.id);
      if (target) target.lanes = nextLanes;
    }, { coalesce });
  };

  const setStepAt = (laneIndex: number, stepIndex: number, value: number, coalesce = false) => {
    const next = lanes.map((lane, li) => {
      if (li !== laneIndex) return lane;
      return {
        ...lane,
        steps: lane.steps.map((step, si) =>
          si === stepIndex ? { ...step, velocity: Math.max(0, Math.min(1, value)) } : step,
        ),
      };
    });
    commitLanes(next, coalesce);
  };

  const toggleStep = (laneIndex: number, stepIndex: number) => {
    const current = lanes[laneIndex]?.steps[stepIndex]?.velocity ?? 0;
    const value = current > 0 ? 0 : velocity;
    paint.current = { painting: value > 0, value, lastIndex: stepIndex };
    setStepAt(laneIndex, stepIndex, value);
    setSelectedLane(laneIndex);
    setSelectedStep(stepIndex);
  };

  const paintStep = (laneIndex: number, stepIndex: number) => {
    if (!paint.current.painting) return;
    if (paint.current.lastIndex === stepIndex) return;
    paint.current.lastIndex = stepIndex;
    setStepAt(laneIndex, stepIndex, paint.current.value, true);
  };

  const changeStepCount = (next: number) => {
    const clamped = Math.max(4, Math.min(64, next));
    setStepCount(clamped);
    const rebuilt = lanes.map((lane) => {
      const steps = [...lane.steps];
      while (steps.length < clamped) steps.push({ velocity: 0 });
      steps.length = clamped;
      return { ...lane, steps };
    });
    commitLanes(rebuilt);
  };

  const clearLane = (laneIndex: number) => {
    commitLanes(
      lanes.map((lane, li) =>
        li === laneIndex ? { ...lane, steps: lane.steps.map(() => ({ velocity: 0 })) } : lane,
      ),
    );
  };

  const clearAll = () => {
    commitLanes(lanes.map((lane) => ({ ...lane, steps: lane.steps.map(() => ({ velocity: 0 })) })));
    showToast('Pattern cleared.');
  };

  const randomizeLane = (laneIndex: number, amount: number) => {
    commitLanes(
      lanes.map((lane, li) => {
        if (li !== laneIndex) return lane;
        return {
          ...lane,
          steps: lane.steps.map((step) => {
            if (step.velocity <= 0) {
              // Occasionally add a new hit so the pattern grows
              if (Math.random() < amount * 0.12) {
                return { ...step, velocity: 0.4 + Math.random() * 0.4 };
              }
              return step;
            }
            return {
              ...step,
              velocity: Math.max(0.05, Math.min(1, step.velocity + (Math.random() - 0.5) * amount)),
            };
          }),
        };
      }),
    );
  };

  const euclidean = (laneIndex: number, hits: number) => {
    const positions = new Set<number>();
    for (let i = 0; i < hits; i++) positions.add(Math.round((i * stepCount) / hits) % stepCount);
    commitLanes(
      lanes.map((lane, li) =>
        li === laneIndex
          ? { ...lane, steps: lane.steps.map((_, si) => ({ velocity: positions.has(si) ? velocity : 0 })) }
          : lane,
      ),
    );
  };

  /** Applies the roll / offset / length editor to the selected step. */
  const applyStepEdit = () => {
    if (selectedStep === null) {
      showToast('Select a step first.');
      return;
    }
    const roll = Math.max(1, Math.min(8, parseInt(rollValue, 10) || 1));
    const offset = Math.max(0, Math.min(0.45, (parseInt(offsetValue, 10) || 0) / 100));
    const length = Math.max(5, Math.min(100, parseInt(lengthValue, 10) || 90)) / 100;
    commitLanes(
      lanes.map((lane, li) => {
        if (li !== selectedLane) return lane;
        return {
          ...lane,
          steps: lane.steps.map((step, si) =>
            si === selectedStep ? { ...step, roll, offset, length } : step,
          ),
        };
      }),
    );
    showToast('Step updated.');
  };

  const currentStep: DrumStep | undefined =
    selectedStep !== null ? lanes[selectedLane]?.steps[selectedStep] : undefined;

  /** Number of hits in a lane, for the summary line. */
  const hitsIn = (laneIndex: number) =>
    lanes[laneIndex]?.steps.filter((s) => s.velocity > 0).length ?? 0;

  return (
    <View>
      {/* Transport-independent controls */}
      <Row wrap style={{ marginBottom: spacing.sm, gap: spacing.xs }}>
        <Chip label="16" active={stepCount === 16} onPress={() => changeStepCount(16)} />
        <Chip label="32" active={stepCount === 32} onPress={() => changeStepCount(32)} />
        <Chip label="64" active={stepCount === 64} onPress={() => changeStepCount(64)} />
        <View style={{ width: spacing.sm }} />
        <Chip label="Clear All" onPress={clearAll} />
        <Chip
          label={showEditor ? 'Step Editor: On' : 'Step Editor'}
          active={showEditor}
          onPress={() => setShowEditor(!showEditor)}
        />
      </Row>

      <Row style={{ marginBottom: spacing.sm, alignItems: 'center' }}>
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginRight: spacing.sm }}>
          Velocity
        </Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={{ flexDirection: 'row', gap: spacing.xs }}>
            {[0.4, 0.6, 0.8, 0.9, 1].map((v) => (
              <Chip
                key={v}
                label={`${Math.round(v * 100)}%`}
                active={Math.abs(velocity - v) < 0.01}
                onPress={() => setVelocity(v)}
              />
            ))}
          </View>
        </ScrollView>
      </Row>

      {/* The grid */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          {/* Step ruler */}
          <View style={[styles.laneRow, { height: 18 }]}>
            <View style={{ width: 78 }} />
            {Array.from({ length: stepCount }, (_, i) => (
              <View key={i} style={[styles.stepCell, styles.rulerCell]}>
                <Text
                  style={[
                    styles.rulerText,
                    {
                      color: i % 4 === 0 ? theme.textMuted : theme.textDim,
                      fontWeight: i % 4 === 0 ? '800' : '400',
                    },
                  ]}
                >
                  {i + 1}
                </Text>
              </View>
            ))}
          </View>

          {lanes.map((lane, laneIndex) => {
            const kit = DEFAULT_KIT[lane.kitIndex] ?? DEFAULT_KIT[0];
            return (
              <View key={lane.kitIndex} style={styles.laneRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedLane === laneIndex }}
                  onPress={() => setSelectedLane(laneIndex)}
                  style={[
                    styles.laneLabel,
                    {
                      width: 78,
                      backgroundColor: selectedLane === laneIndex ? theme.surfaceRaised : 'transparent',
                      borderLeftColor: kit.color,
                    },
                  ]}
                >
                  <Text style={[styles.laneName, { color: theme.text }]} numberOfLines={1}>
                    {kit.name}
                  </Text>
                  <Text style={[styles.laneCount, { color: theme.textDim }]}>{hitsIn(laneIndex)}</Text>
                </Pressable>

                {lane.steps.map((step, stepIndex) => {
                  const active = step.velocity > 0;
                  const isBeat = stepIndex % 4 === 0;
                  const isSelected = selectedLane === laneIndex && selectedStep === stepIndex;
                  return (
                    <Pressable
                      key={stepIndex}
                      accessibilityRole="button"
                      accessibilityLabel={`${kit.name} step ${stepIndex + 1}`}
                      accessibilityState={{ selected: active }}
                      onPress={() => toggleStep(laneIndex, stepIndex)}
                      onTouchStart={() => {
                        if (paint.current.painting) paintStep(laneIndex, stepIndex);
                      }}
                      style={[
                        styles.stepCell,
                        {
                          backgroundColor: active
                            ? kit.color
                            : isBeat
                              ? theme.surfaceRaised
                              : theme.surfaceSunken,
                          opacity: active ? 0.35 + step.velocity * 0.65 : 1,
                          borderColor: isSelected ? theme.text : theme.border,
                          borderWidth: isSelected ? 2 : StyleSheet.hairlineWidth,
                        },
                      ]}
                    >
                      {active ? (
                        <View style={styles.stepMarks}>
                          {step.roll && step.roll > 1 ? (
                            <Text style={styles.rollMark}>{step.roll}</Text>
                          ) : null}
                          {step.offset ? <View style={styles.offsetMark} /> : null}
                        </View>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            );
          })}
        </View>
      </ScrollView>

      <Spacer size={spacing.sm} />

      {/* Lane tools */}
      <Panel title={`Lane tools · ${DEFAULT_KIT[lanes[selectedLane]?.kitIndex ?? 0]?.name ?? 'Kick'}`}>
        <Row wrap style={{ gap: spacing.xs, marginBottom: spacing.sm }}>
          <Button label="Clear Lane" variant="danger" small onPress={() => clearLane(selectedLane)} />
          <Button label="Randomise" variant="outline" small onPress={() => randomizeLane(selectedLane, 0.35)} />
          <Button label="Randomise +" variant="outline" small onPress={() => randomizeLane(selectedLane, 0.7)} />
        </Row>
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginBottom: spacing.xs }}>
          Euclidean rhythm
        </Text>
        <Row wrap style={{ gap: spacing.xs }}>
          {[2, 3, 4, 5, 7, 9, 11, 13].map((hits) => (
            <Chip key={hits} label={`${hits}`} onPress={() => euclidean(selectedLane, hits)} />
          ))}
        </Row>
      </Panel>

      {/* Step editor */}
      {showEditor ? (
        <Panel title={`Step ${selectedStep !== null ? selectedStep + 1 : '—'} editor`}>
          {selectedStep === null ? (
            <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>
              Tap a step in the grid to edit its roll, offset and length.
            </Text>
          ) : (
            <View>
              <Row style={{ gap: spacing.sm, marginBottom: spacing.sm }}>
                <TextField
                  label="Roll (1-8)"
                  value={rollValue}
                  onChangeText={setRollValue}
                  keyboardType="number-pad"
                  style={{ flex: 1 }}
                />
                <TextField
                  label="Offset %"
                  value={offsetValue}
                  onChangeText={setOffsetValue}
                  keyboardType="number-pad"
                  style={{ flex: 1 }}
                />
                <TextField
                  label="Length %"
                  value={lengthValue}
                  onChangeText={setLengthValue}
                  keyboardType="number-pad"
                  style={{ flex: 1 }}
                />
              </Row>
              <Row style={{ gap: spacing.xs }}>
                <Button label="Apply" variant="primary" small onPress={applyStepEdit} />
                <Button
                  label="Clear Step"
                  variant="danger"
                  small
                  onPress={() => setStepAt(selectedLane, selectedStep, 0)}
                />
                <Button
                  label="Set Velocity"
                  variant="outline"
                  small
                  onPress={() => setStepAt(selectedLane, selectedStep, velocity)}
                />
              </Row>
              {currentStep ? (
                <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginTop: spacing.sm }}>
                  velocity {Math.round(currentStep.velocity * 100)}%
                  {currentStep.roll ? ` · roll ${currentStep.roll}` : ''}
                  {currentStep.offset ? ` · offset ${Math.round(currentStep.offset * 100)}%` : ''}
                  {currentStep.length ? ` · length ${Math.round(currentStep.length * 100)}%` : ''}
                </Text>
              ) : null}
            </View>
          )}
        </Panel>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  laneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 3,
  },
  stepCell: {
    width: 30,
    height: STEP_HEIGHT,
    marginRight: 2,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  rulerCell: {
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  rulerText: {
    fontSize: 9,
    fontVariant: ['tabular-nums'],
  },
  laneLabel: {
    height: STEP_HEIGHT,
    marginRight: spacing.sm,
    paddingLeft: spacing.sm,
    borderLeftWidth: 3,
    borderRadius: radius.sm,
    justifyContent: 'center',
  },
  laneName: {
    fontSize: fontSize.sm,
    fontWeight: '700',
  },
  laneCount: {
    fontSize: 9,
    fontVariant: ['tabular-nums'],
  },
  stepMarks: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rollMark: {
    color: 'rgba(0,0,0,0.75)',
    fontSize: 10,
    fontWeight: '900',
  },
  offsetMark: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
});
