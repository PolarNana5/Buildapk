/**
 * KIDZ STUDIO visual identity.
 *
 * Dark AMOLED base with a purple/red underground accent set. Everything the UI
 * draws reads from here, so a theme change is a single object swap.
 */

export interface Theme {
  name: string;
  background: string;
  surface: string;
  surfaceRaised: string;
  surfaceSunken: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  textDim: string;
  primary: string;
  primaryDim: string;
  accent: string;
  accentDim: string;
  danger: string;
  success: string;
  warning: string;
  /** piano roll and grid colours */
  gridLine: string;
  gridLineStrong: string;
  blackKey: string;
  whiteKey: string;
  /** waveform and meter colours */
  waveform: string;
  meterLow: string;
  meterMid: string;
  meterHigh: string;
}

export const THEMES: Record<string, Theme> = {
  underground: {
    name: 'Underground',
    background: '#08070d',
    surface: '#12101a',
    surfaceRaised: '#1a1725',
    surfaceSunken: '#050409',
    border: '#2a2438',
    borderStrong: '#3d3450',
    text: '#f2eefb',
    textMuted: '#a89fc4',
    textDim: '#6b6288',
    primary: '#a855f7',
    primaryDim: '#6d28d9',
    accent: '#f43f5e',
    accentDim: '#9f1239',
    danger: '#ef4444',
    success: '#22c55e',
    warning: '#f59e0b',
    gridLine: '#1e1a2b',
    gridLineStrong: '#332b47',
    blackKey: '#0d0b14',
    whiteKey: '#e8e3f5',
    waveform: '#a855f7',
    meterLow: '#22c55e',
    meterMid: '#f59e0b',
    meterHigh: '#ef4444',
  },
  sigilkore: {
    name: 'Sigilkore',
    background: '#050508',
    surface: '#0c0a12',
    surfaceRaised: '#141020',
    surfaceSunken: '#020204',
    border: '#241d33',
    borderStrong: '#37294d',
    text: '#f5f0ff',
    textMuted: '#9d92b8',
    textDim: '#5f5678',
    primary: '#c026d3',
    primaryDim: '#86198f',
    accent: '#ff2d55',
    accentDim: '#a3123a',
    danger: '#ff3b30',
    success: '#30d158',
    warning: '#ff9f0a',
    gridLine: '#181227',
    gridLineStrong: '#2a1f3d',
    blackKey: '#08060d',
    whiteKey: '#f0e9ff',
    waveform: '#c026d3',
    meterLow: '#30d158',
    meterMid: '#ff9f0a',
    meterHigh: '#ff3b30',
  },
  hardstyle: {
    name: 'Hardstyle',
    background: '#0a0608',
    surface: '#160d12',
    surfaceRaised: '#20131a',
    surfaceSunken: '#060305',
    border: '#33191f',
    borderStrong: '#4d2530',
    text: '#fff2f4',
    textMuted: '#c49aa4',
    textDim: '#7d5a63',
    primary: '#ff3b30',
    primaryDim: '#a31d18',
    accent: '#ff9500',
    accentDim: '#a35f00',
    danger: '#ff453a',
    success: '#32d74b',
    warning: '#ffd60a',
    gridLine: '#22131a',
    gridLineStrong: '#3a2029',
    blackKey: '#0d0709',
    whiteKey: '#ffe8ec',
    waveform: '#ff3b30',
    meterLow: '#32d74b',
    meterMid: '#ffd60a',
    meterHigh: '#ff453a',
  },
  ambient: {
    name: 'Ambient',
    background: '#070a0c',
    surface: '#0f1418',
    surfaceRaised: '#171e24',
    surfaceSunken: '#04070a',
    border: '#223038',
    borderStrong: '#33454f',
    text: '#eef6f9',
    textMuted: '#93aab5',
    textDim: '#5d717c',
    primary: '#22d3ee',
    primaryDim: '#0e7490',
    accent: '#34d399',
    accentDim: '#047857',
    danger: '#f87171',
    success: '#4ade80',
    warning: '#fbbf24',
    gridLine: '#16212a',
    gridLineStrong: '#243440',
    blackKey: '#0a1014',
    whiteKey: '#e6f4f8',
    waveform: '#22d3ee',
    meterLow: '#4ade80',
    meterMid: '#fbbf24',
    meterHigh: '#f87171',
  },
  mono: {
    name: 'Monochrome',
    background: '#0a0a0a',
    surface: '#141414',
    surfaceRaised: '#1f1f1f',
    surfaceSunken: '#050505',
    border: '#2e2e2e',
    borderStrong: '#454545',
    text: '#f5f5f5',
    textMuted: '#a3a3a3',
    textDim: '#6b6b6b',
    primary: '#e5e5e5',
    primaryDim: '#a3a3a3',
    accent: '#ffffff',
    accentDim: '#737373',
    danger: '#ef4444',
    success: '#22c55e',
    warning: '#eab308',
    gridLine: '#1c1c1c',
    gridLineStrong: '#2e2e2e',
    blackKey: '#0a0a0a',
    whiteKey: '#f0f0f0',
    waveform: '#e5e5e5',
    meterLow: '#22c55e',
    meterMid: '#eab308',
    meterHigh: '#ef4444',
  },
};

export const DEFAULT_THEME = 'underground';

/** Spacing scale used across every screen. */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

/** Border radii. */
export const radius = {
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
  pill: 999,
};

export const fontSize = {
  xs: 10,
  sm: 12,
  md: 14,
  lg: 16,
  xl: 20,
  xxl: 28,
  display: 36,
};

/** Standard touch target size; every interactive element meets this. */
export const TOUCH_TARGET = 44;
