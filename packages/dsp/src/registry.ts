import type { PluginCategory, PluginContext, PluginDefinition, PluginPreset } from './types.js';

const registry = new Map<string, PluginDefinition>();

export function registerPlugin(definition: PluginDefinition): PluginDefinition {
  if (registry.has(definition.id)) {
    throw new Error(`Plugin "${definition.id}" is already registered`);
  }
  if (definition.params.length === 0) {
    throw new Error(`Plugin "${definition.id}" must declare at least one parameter`);
  }
  registry.set(definition.id, definition);
  return definition;
}

export function getPlugin(id: string): PluginDefinition | undefined {
  return registry.get(id);
}

export function listPlugins(category?: PluginCategory): PluginDefinition[] {
  const all = [...registry.values()];
  return category ? all.filter((p) => p.category === category) : all;
}

export function searchPlugins(query: string): PluginDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return listPlugins();
  return listPlugins().filter(
    (p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q) || p.category.includes(q),
  );
}

export function clearRegistry(): void {
  registry.clear();
}

export function createProcessor(id: string, ctx: PluginContext) {
  const definition = getPlugin(id);
  if (!definition) throw new Error(`Unknown plugin: ${id}`);
  return definition.create(ctx);
}

export function defaultPresetValues(definition: PluginDefinition): number[] {
  return definition.params.map((p) => p.default);
}

export function presetByName(definition: PluginDefinition, name: string): PluginPreset | undefined {
  return definition.presets.find((p) => p.name === name);
}

/** Parameter value helpers shared by the UI and the automation system. */
export function normalizeParam(spec: { min: number; max: number }, value: number): number {
  return spec.max === spec.min ? 0 : (value - spec.min) / (spec.max - spec.min);
}

export function denormalizeParam(
  spec: { min: number; max: number; logarithmic?: boolean },
  normalized: number,
): number {
  const n = Math.max(0, Math.min(1, normalized));
  if (spec.logarithmic) {
    return spec.min * Math.pow(spec.max / spec.min, n);
  }
  return spec.min + (spec.max - spec.min) * n;
}

export function paramToNormalized(spec: { min: number; max: number; logarithmic?: boolean }, value: number): number {
  if (spec.logarithmic) {
    return Math.log(Math.max(value, 1e-9) / spec.min) / Math.log(spec.max / spec.min);
  }
  return normalizeParam(spec, value);
}

export function formatParamValue(spec: { unit?: string; steps?: string[] }, value: number): string {
  if (spec.steps) {
    const index = Math.round(value);
    return spec.steps[index] ?? `${value}`;
  }
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100;
  return spec.unit ? `${rounded} ${spec.unit}` : `${rounded}`;
}
