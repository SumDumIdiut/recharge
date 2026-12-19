/** The abilities and one-shot events that a trade can exchange. */
import { eachLayer } from '../core/layers.js';
import type { AmpMap } from '../core/map.js';
import { nodeById } from '../nodes/registry.js';
import { behaviorDef } from '../nodes/behaviors.js';
import type { NodeManifest } from '../nodes/manifest.js';

export const TRADE_ABILITIES = [
  { value: 'dash', label: 'Dash', counted: true },
  { value: 'doubleJump', label: 'Air jump', counted: true },
  { value: 'wallJump', label: 'Wall jump' },
  { value: 'blockSwap', label: 'Block swap dash' },
  { value: 'omniDash', label: 'Omni dash' },
  { value: 'zipMovers', label: 'Zip movers' },
  { value: 'refreshers', label: 'Orbs' },
  { value: 'teleporters', label: 'Teleporters' },
  { value: 'personalLight', label: 'Personal light' },
] as Array<{ value: string; label: string; counted?: boolean }>;

export const tradeAbility = (id: string) => TRADE_ABILITIES.find(a => a.value === id);
export const signalName = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

// Continuous effects need an enter/exit pair, and kill needs a physical spike.
export const TRADE_TRIGGERS = new Set(['background', 'media', 'music', 'sfx', 'show', 'hide', 'toggle', 'move', 'startZip', 'swapBlocks', 'teleport', 'respawn', 'message', 'launch', 'abilities', 'refill']);
export const canTradeNode = (m?: NodeManifest): boolean => !!m?.build.behaviors.length && m.build.behaviors.every(b => b.behavior !== 'kill' && !behaviorDef(b.behavior)?.whileInside && b.event !== 'stay');

/** Trade receivers are named so several triggers/nodes can listen to one trade,
 * and moving a receiver around the map does not break the link. */
export function tradeSignalNames(map: AmpMap): string[] {
  const found = new Set<string>();
  for (const { data } of eachLayer(map, 'triggers')) for (const value of data.values()) {
    const t = value as { kind?: string; tradeSignal?: string };
    const signal = signalName(t?.tradeSignal);
    if (signal && TRADE_TRIGGERS.has(t?.kind ?? '')) found.add(signal);
  }
  for (const { data } of eachLayer(map, 'nodes')) for (const value of data.values()) {
    const n = value as { nodeId?: string; _tradeSignal?: string };
    const signal = signalName(n?._tradeSignal);
    if (signal && n?.nodeId && canTradeNode(nodeById(n.nodeId))) found.add(signal);
  }
  return [...found].sort();
}
