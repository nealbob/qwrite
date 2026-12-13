/**
 * Tier selector (Default / Small / Medium / Large) and open model combobox for CLI agents.
 *
 * Actions and the free-text Prompt select a capability tier (`default` | `small` | `medium` | `large`),
 * while each CLI agent maps Small / Medium / Large to a model alias or exact version ID plus optional
 * thinking effort in Settings > AI Agents.
 */
import { useId } from 'react';
import type {
  AiConfig,
  AiCustomizableTierId,
  AiEffortLevel,
  AiModelTierId,
  AiRunnerInfo,
  AiTierBinding,
} from '@qwrite/core/types';

export const TIER_ORDER: readonly AiModelTierId[] = ['default', 'small', 'medium', 'large'];
export const CUSTOMIZABLE_TIERS: readonly AiCustomizableTierId[] = ['small', 'medium', 'large'];

export const TIER_LABELS: Record<AiModelTierId, string> = {
  default: 'Default',
  small: 'Small',
  medium: 'Medium',
  large: 'Large',
};

export const EFFORT_OPTIONS: ReadonlyArray<{ id: AiEffortLevel; label: string }> = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' },
];

const KNOWN_LABELS: Record<string, string> = {
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  opus: 'Opus',
  'claude-sonnet-4-6': 'Claude Sonnet 4.6',
  'claude-haiku-4-5-20251001': 'Claude Haiku 4.5',
  'claude-opus-4-6': 'Claude Opus 4.6',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-flash-lite': 'Gemini 2.5 Flash-Lite',
  'gpt-5': 'GPT-5',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-4o': 'GPT-4o',
  'gpt-4o-mini': 'GPT-4o Mini',
  o3: 'o3',
  'anthropic/claude-sonnet-4.6': 'Claude Sonnet 4.6',
  'anthropic/claude-haiku-4.5': 'Claude Haiku 4.5',
  'anthropic/claude-opus-4.6': 'Claude Opus 4.6',
};

/** Friendly display name for a model alias or exact version string. */
export function formatModelLabel(modelId: string | undefined, runner?: AiRunnerInfo): string {
  const m = (modelId ?? '').trim();
  if (!m) return 'Default';
  const hit = runner?.modelOptions?.find((o) => o.id === m);
  if (hit) return hit.label;
  const known = KNOWN_LABELS[m.toLowerCase()];
  if (known) return known;
  // Preserve exact version strings with digits (e.g. "claude-sonnet-4-6") cleanly if user typed a specific slug.
  if (/\d/.test(m) && m.includes('-')) return m;
  return m
    .split(/[-_\s]+/)
    .map((w) => (/^(gpt|o\d)$/i.test(w) ? w.toUpperCase() : w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export function formatEffortLabel(effort?: AiEffortLevel): string {
  if (!effort) return '';
  return EFFORT_OPTIONS.find((o) => o.id === effort)?.label ?? effort;
}

export function resolveUiTierBinding(
  config: AiConfig | null | undefined,
  runner: AiRunnerInfo | undefined,
  tier: AiModelTierId | undefined,
): AiTierBinding {
  const t = tier ?? 'medium';
  if (t === 'default' || !runner) return {};
  return config?.runnerTiers?.[runner.id]?.[t] ?? {};
}

/** Human-readable summary of a tier for the active agent, e.g. "Medium · Sonnet" or "Large · Opus (High)". */
export function formatTierSummary(
  tier: AiModelTierId | undefined,
  config: AiConfig | null | undefined,
  runner?: AiRunnerInfo,
): string {
  const t: AiModelTierId = tier ?? 'medium';
  if (t === 'default') return 'Default';
  const b = resolveUiTierBinding(config, runner, t);
  const parts: string[] = [TIER_LABELS[t]];
  if (b.model?.trim()) {
    const modelStr = formatModelLabel(b.model, runner);
    const effortStr = b.effort ? formatEffortLabel(b.effort) : '';
    parts.push(effortStr ? `${modelStr} (${effortStr})` : modelStr);
  }
  return parts.join(' · ');
}

function formatTierOptionLabel(
  tier: AiModelTierId,
  config: AiConfig | null | undefined,
  runner?: AiRunnerInfo,
): string {
  if (tier === 'default') return 'Default';
  const b = resolveUiTierBinding(config, runner, tier);
  if (!b.model?.trim() && !b.effort) return TIER_LABELS[tier];
  const detail = [
    b.model?.trim() ? formatModelLabel(b.model, runner) : '',
    b.effort ? formatEffortLabel(b.effort) : '',
  ]
    .filter(Boolean)
    .join(', ');
  return detail ? `${TIER_LABELS[tier]} (${detail})` : TIER_LABELS[tier];
}

export function TierSelect({
  tier,
  config,
  runner,
  disabled,
  ariaLabel,
  className,
  onChange,
}: {
  tier: AiModelTierId | undefined;
  config?: AiConfig | null;
  runner?: AiRunnerInfo;
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
  onChange: (next: AiModelTierId) => void;
}) {
  const value: AiModelTierId = tier && TIER_ORDER.includes(tier) ? tier : 'medium';
  return (
    <select
      className={`qw-input ${className ?? ''}`}
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as AiModelTierId)}
    >
      {TIER_ORDER.map((t) => (
        <option key={t} value={t}>
          {formatTierOptionLabel(t, config, runner)}
        </option>
      ))}
    </select>
  );
}

/** Open text input with datalist suggestions so any model alias or exact version ID works. */
export function ModelComboInput({
  runner,
  value,
  disabled,
  placeholder,
  ariaLabel,
  className,
  onChange,
}: {
  runner?: AiRunnerInfo;
  value: string;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  onChange: (next: string) => void;
}) {
  const listId = useId();
  const options = runner?.modelOptions ?? [];
  return (
    <>
      <input
        className={`qw-input ${className ?? ''}`}
        list={options.length ? listId : undefined}
        aria-label={ariaLabel}
        placeholder={placeholder ?? (runner?.defaultModelHint ? `e.g. ${runner.defaultModelHint}` : 'CLI default')}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      {options.length > 0 && (
        <datalist id={listId}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </datalist>
      )}
    </>
  );
}
