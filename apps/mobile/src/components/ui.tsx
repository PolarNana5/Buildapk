/**
 * Shared UI primitives.
 *
 * Every interactive control here is a real control: it either changes audio
 * state or navigates. Nothing is decorative.
 */

import React, { useRef } from 'react';
import {
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  StyleSheet,
  type ViewStyle,
  type TextStyle,
  type TextInputProps,
  type PressableProps,
} from 'react-native';

import { radius, spacing, fontSize, TOUCH_TARGET } from '../theme';
import { useStore } from '../store';

/* ------------------------------------------------------------------ */
/* Surfaces                                                            */
/* ------------------------------------------------------------------ */

export function Panel({
  children,
  style,
  title,
  right,
}: {
  children: React.ReactNode;
  style?: ViewStyle | ViewStyle[];
  title?: string;
  right?: React.ReactNode;
}) {
  const { theme } = useStore();
  return (
    <View style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }, style]}>
      {title ? (
        <View style={styles.panelHeader}>
          <Text style={[styles.panelTitle, { color: theme.textMuted }]}>{title.toUpperCase()}</Text>
          {right}
        </View>
      ) : null}
      {children}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

export type ButtonVariant = 'primary' | 'accent' | 'ghost' | 'outline' | 'danger';

export function Button({
  label,
  onPress,
  variant = 'ghost',
  disabled,
  style,
  icon,
  small,
  testID,
}: {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  style?: ViewStyle | ViewStyle[];
  icon?: string;
  small?: boolean;
  testID?: string;
}) {
  const { theme } = useStore();
  const colors = {
    primary: { bg: theme.primary, fg: '#0a0612', border: theme.primary },
    accent: { bg: theme.accent, fg: '#14060a', border: theme.accent },
    ghost: { bg: theme.surfaceRaised, fg: theme.text, border: theme.border },
    outline: { bg: 'transparent', fg: theme.text, border: theme.borderStrong },
    danger: { bg: theme.danger, fg: '#1a0606', border: theme.danger },
  }[variant];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        {
          backgroundColor: colors.bg,
          borderColor: colors.border,
          opacity: disabled ? 0.4 : pressed ? 0.75 : 1,
        },
        style,
      ]}
    >
      {icon ? <Text style={[styles.buttonIcon, { color: colors.fg }]}>{icon}</Text> : null}
      <Text
        style={[
          styles.buttonLabel,
          small && styles.buttonLabelSmall,
          { color: colors.fg },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A toggle button that reflects an on/off state. */
export function Toggle({
  label,
  active,
  onPress,
  style,
  testID,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  style?: ViewStyle | ViewStyle[];
  testID?: string;
}) {
  const { theme } = useStore();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.toggle,
        {
          backgroundColor: active ? theme.primaryDim : theme.surfaceRaised,
          borderColor: active ? theme.primary : theme.border,
          opacity: pressed ? 0.8 : 1,
        },
        style,
      ]}
    >
      <Text
        style={[
          styles.toggleLabel,
          { color: active ? theme.text : theme.textMuted },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/* ------------------------------------------------------------------ */
/* Knob                                                                */
/* ------------------------------------------------------------------ */

/**
 * A rotary control driven by vertical drag.
 *
 * The drag maps to the parameter's real min/max range, so the value shown is
 * the value the DSP receives. No animation stands in for the audio change.
 */
export function Knob({
  label,
  value,
  min,
  max,
  onChange,
  unit = '',
  format,
  logarithmic = false,
  size = 54,
  accent,
  steps,
  testID,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  unit?: string;
  format?: (value: number) => string;
  logarithmic?: boolean;
  size?: number;
  accent?: string;
  steps?: string[];
  testID?: string;
}) {
  const { theme } = useStore();
  const drag = useRef<{ startY: number; startValue: number } | null>(null);

  const color = accent ?? theme.primary;
  const fraction = logarithmic
    ? (Math.log(Math.max(value, min)) - Math.log(Math.max(min, 1e-6))) /
      (Math.log(max) - Math.log(Math.max(min, 1e-6)))
    : (value - min) / (max - min);

  const display = steps && steps.length > 0
    ? steps[Math.max(0, Math.min(steps.length - 1, Math.round(fraction * (steps.length - 1))))]
    : format
      ? format(value)
      : `${value.toFixed(value < 10 ? 2 : 1)}${unit}`;

  const start = (y: number) => {
    drag.current = { startY: y, startValue: value };
  };

  const move = (y: number) => {
    if (!drag.current) return;
    const delta = (drag.current.startY - y) / 150; // 150px for a full sweep
    if (steps && steps.length > 0) {
      const index = Math.round(drag.current.startValue);
      const next = Math.max(0, Math.min(steps.length - 1, index + Math.round(delta * (steps.length - 1))));
      // Stepped parameters store their index, so pass the index back
      onChange(next);
      return;
    }
    let next: number;
    if (logarithmic) {
      const lo = Math.log(Math.max(min, 1e-6));
      const hi = Math.log(max);
      const t = (Math.log(Math.max(drag.current.startValue, min)) - lo) / (hi - lo);
      next = Math.exp(lo + Math.max(0, Math.min(1, t + delta)) * (hi - lo));
    } else {
      next = drag.current.startValue + delta * (max - min);
    }
    onChange(Math.max(min, Math.min(max, next)));
  };

  const end = () => {
    drag.current = null;
  };

  // Arc drawn as a rotated view; 270 degrees of travel
  const angle = -135 + fraction * 270;

  return (
    <View style={[styles.knob, { width: size + 12 }]}>
      <Pressable
        testID={testID}
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min, max, now: value, text: display }}
        onTouchStart={(e) => start(e.nativeEvent.pageY)}
        onTouchMove={(e) => move(e.nativeEvent.pageY)}
        onTouchEnd={end}
        onTouchCancel={end}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(e) => start(e.nativeEvent.pageY)}
        onResponderMove={(e) => move(e.nativeEvent.pageY)}
        onResponderRelease={end}
        style={[
          styles.knobDial,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: theme.surfaceSunken,
            borderColor: theme.borderStrong,
          },
        ]}
      >
        <View style={[styles.knobIndicator, { transform: [{ rotate: `${angle}deg` }] }]}>
          <View style={[styles.knobPointer, { backgroundColor: color }]} />
        </View>
      </Pressable>
      <Text style={[styles.knobValue, { color: theme.text }]} numberOfLines={1}>
        {display}
      </Text>
      <Text style={[styles.knobLabel, { color: theme.textDim }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Fader                                                               */
/* ------------------------------------------------------------------ */

/** A vertical level fader. */
export function Fader({
  value,
  min,
  max,
  onChange,
  height = 120,
  label,
  testID,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  height?: number;
  label?: string;
  testID?: string;
}) {
  const { theme } = useStore();
  const drag = useRef<{ startY: number; startValue: number } | null>(null);
  const fraction = (value - min) / (max - min);
  const thumbY = height - fraction * height;

  const move = (y: number) => {
    if (!drag.current) return;
    const delta = (drag.current.startY - y) / height;
    onChange(
      Math.max(min, Math.min(max, drag.current.startValue + delta * (max - min))),
    );
  };

  return (
    <View style={styles.faderWrap}>
      {label ? (
        <Text style={[styles.faderLabel, { color: theme.textDim }]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
      <Pressable
        testID={testID}
        accessibilityRole="adjustable"
        accessibilityLabel={label ?? 'level'}
        accessibilityValue={{ min, max, now: value }}
        style={[styles.faderTrack, { height, backgroundColor: theme.surfaceSunken, borderColor: theme.border }]}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(e) => {
          drag.current = { startY: e.nativeEvent.pageY, startValue: value };
        }}
        onResponderMove={(e) => move(e.nativeEvent.pageY)}
        onResponderRelease={() => {
          drag.current = null;
        }}
      >
        <View
          style={[
            styles.faderThumb,
            {
              top: thumbY - 6,
              backgroundColor: theme.primary,
              borderColor: theme.primaryDim,
            },
          ]}
        />
      </Pressable>
      <Text style={[styles.faderValue, { color: theme.textMuted }]}>
        {value > -60 ? `${value.toFixed(1)} dB` : '-inf'}
      </Text>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Meter                                                               */
/* ------------------------------------------------------------------ */

/** A level meter bar. `level` is a linear amplitude, 0..1+. */
export function Meter({
  level,
  height = 8,
  vertical = false,
  peakHold = 0,
}: {
  level: number;
  height?: number;
  vertical?: boolean;
  peakHold?: number;
}) {
  const { theme } = useStore();
  const db = level > 0 ? 20 * Math.log10(level) : -60;
  const fraction = Math.max(0, Math.min(1, (db + 60) / 66));
  const color = fraction > 0.92 ? theme.meterHigh : fraction > 0.72 ? theme.meterMid : theme.meterLow;

  if (vertical) {
    return (
      <View style={[styles.meterVertical, { height, backgroundColor: theme.surfaceSunken }]}>
        <View
          style={[
            styles.meterVerticalFill,
            { height: `${fraction * 100}%`, backgroundColor: color },
          ]}
        />
        {peakHold > 0 ? (
          <View
            style={[
              styles.meterPeak,
              {
                bottom: `${Math.max(0, Math.min(1, (20 * Math.log10(peakHold) + 60) / 66)) * 100}%`,
                backgroundColor: theme.text,
              },
            ]}
          />
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.meterHorizontal, { height, backgroundColor: theme.surfaceSunken }]}>
      <View style={[styles.meterHorizontalFill, { width: `${fraction * 100}%`, backgroundColor: color }]} />
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

export function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType,
  style,
  ...rest
}: {
  label?: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  keyboardType?: TextInputProps['keyboardType'];
  style?: ViewStyle | ViewStyle[];
} & Omit<TextInputProps, 'value' | 'onChangeText' | 'style'>) {
  const { theme } = useStore();
  return (
    <View style={style}>
      {label ? (
        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>{label}</Text>
      ) : null}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.textDim}
        keyboardType={keyboardType}
        style={[
          styles.input,
          {
            color: theme.text,
            backgroundColor: theme.surfaceSunken,
            borderColor: theme.border,
          },
        ]}
        {...rest}
      />
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Layout helpers                                                      */
/* ------------------------------------------------------------------ */

export function Row({
  children,
  style,
  wrap,
}: {
  children: React.ReactNode;
  style?: ViewStyle | ViewStyle[];
  wrap?: boolean;
}) {
  return <View style={[styles.row, wrap && styles.rowWrap, style]}>{children}</View>;
}

export function Spacer({ size = spacing.md }: { size?: number }) {
  return <View style={{ height: size }} />;
}

export function Divider() {
  const { theme } = useStore();
  return <View style={[styles.divider, { backgroundColor: theme.border }]} />;
}

/** A scrollable screen body with consistent padding. */
export function ScreenBody({ children, style }: { children: React.ReactNode; style?: ViewStyle | ViewStyle[] }) {
  return (
    <ScrollView
      style={[styles.screenBody, style]}
      contentContainerStyle={styles.screenBodyContent}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

export function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  const { theme } = useStore();
  return (
    <View style={styles.sectionTitleRow}>
      <Text style={[styles.sectionTitle, { color: theme.text }]}>{children}</Text>
      {right}
    </View>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: React.ReactNode }) {
  const { theme } = useStore();
  return (
    <View style={styles.empty}>
      <Text style={[styles.emptyTitle, { color: theme.textMuted }]}>{title}</Text>
      {hint ? <Text style={[styles.emptyHint, { color: theme.textDim }]}>{hint}</Text> : null}
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

/** A horizontal chip used for scales, presets and categories. */
export function Chip({
  label,
  active,
  onPress,
  style,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  style?: ViewStyle | ViewStyle[];
}) {
  const { theme } = useStore();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: active ? theme.primaryDim : theme.surfaceRaised,
          borderColor: active ? theme.primary : theme.border,
          opacity: pressed ? 0.8 : 1,
        },
        style,
      ]}
    >
      <Text style={[styles.chipLabel, { color: active ? theme.text : theme.textMuted }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const styles = StyleSheet.create({
  panel: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  panelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  panelTitle: {
    fontSize: fontSize.xs,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: TOUCH_TARGET,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    gap: spacing.xs,
  },
  buttonSmall: {
    minHeight: 34,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  buttonIcon: {
    fontSize: fontSize.md,
  },
  buttonLabel: {
    fontSize: fontSize.md,
    fontWeight: '600',
  },
  buttonLabelSmall: {
    fontSize: fontSize.sm,
  },
  toggle: {
    minHeight: 38,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleLabel: {
    fontSize: fontSize.sm,
    fontWeight: '600',
  },
  knob: {
    alignItems: 'center',
    marginHorizontal: spacing.xs,
    marginVertical: spacing.xs,
  },
  knobDial: {
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  knobIndicator: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  knobPointer: {
    width: 3,
    height: '38%',
    borderRadius: 2,
    position: 'absolute',
    top: '12%',
  },
  knobValue: {
    fontSize: fontSize.sm,
    fontWeight: '700',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  knobLabel: {
    fontSize: fontSize.xs,
    marginTop: 1,
  },
  faderWrap: {
    alignItems: 'center',
    gap: spacing.xs,
  },
  faderTrack: {
    width: 34,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: 'flex-end',
  },
  faderThumb: {
    position: 'absolute',
    left: 2,
    right: 2,
    height: 12,
    borderRadius: 3,
    borderWidth: 1,
  },
  faderLabel: {
    fontSize: fontSize.xs,
  },
  faderValue: {
    fontSize: fontSize.xs,
    fontVariant: ['tabular-nums'],
  },
  meterHorizontal: {
    width: '100%',
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  meterHorizontalFill: {
    height: '100%',
    borderRadius: radius.sm,
  },
  meterVertical: {
    width: 10,
    borderRadius: radius.sm,
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  meterVerticalFill: {
    width: '100%',
  },
  meterPeak: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
  },
  fieldLabel: {
    fontSize: fontSize.xs,
    marginBottom: 4,
    fontWeight: '600',
  },
  input: {
    minHeight: TOUCH_TARGET,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontSize: fontSize.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowWrap: {
    flexWrap: 'wrap',
  },
  divider: {
    height: 1,
    marginVertical: spacing.md,
  },
  screenBody: {
    flex: 1,
  },
  screenBodyContent: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
    marginTop: spacing.xs,
  },
  sectionTitle: {
    fontSize: fontSize.lg,
    fontWeight: '700',
  },
  empty: {
    alignItems: 'center',
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
  },
  emptyTitle: {
    fontSize: fontSize.md,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyHint: {
    fontSize: fontSize.sm,
    marginTop: spacing.xs,
    textAlign: 'center',
    lineHeight: 18,
  },
  emptyAction: {
    marginTop: spacing.lg,
  },
  chip: {
    minHeight: 34,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    justifyContent: 'center',
  },
  chipLabel: {
    fontSize: fontSize.sm,
    fontWeight: '600',
  },
});
