/** The map document: named layers of keyed values (cell key -> value), plus identity. Every content type owns one layer. */
import { DEFAULT_LAYERS, type EditorLayer } from './layers.js';
import type { Json } from './types.js';

export type LayerData = Map<string, unknown>;
export type MapListener = (layer: string, key: string, before: unknown, after: unknown) => void;

/** One image the map carries in its own `assets/` folder, available as a brush and placed as a `customSprite`. */
export interface ImageAsset {
  /** The file name under the map's `assets/` folder; unique within the map. */
  name: string;
  /** A data URL for drawing it in the editor; when `dirty`, also the bytes to write on save. */
  url: string;
  /** True for a fresh upload whose bytes are not on disk yet (so a save writes them). */
  dirty?: boolean;
}

/** One music file the map carries in its own `assets/` folder, picked by a Music trigger as `asset:<name>`. */
export interface MusicAsset {
  /** The file name under the map's `assets/` folder; unique within the map (images included, they share the folder). */
  name: string;
  /** For a fresh import not copied yet: the file on disk the bridge copies into `assets/` on the next save. */
  source?: string;
}

export class AmpMap {
  name = 'Untitled map';
  description = '';
  layers: Record<string, LayerData> = {};
  /** The editor layers, bottom first. */
  layerDefs: EditorLayer[] = DEFAULT_LAYERS();
  /** The level background shown behind the map (a view aid: the game plays the level's own), and whether it drifts with the camera. Saved in the file's `amp` block. */
  backdrop = 'level';
  parallax = true;
  /** Group ids that start hidden in the game (a Show / Toggle trigger reveals them). Saved as the file's `hiddenGroups`. */
  hiddenGroups: string[] = [];
  /** The map's own uploaded images (file name + a data URL for drawing). Their names save as the file's `images`; the bytes live in the map's `assets/` folder. */
  images: ImageAsset[] = [];
  /** The map's own imported music files. Their names save as the file's `musicFiles`; the files live in the map's `assets/` folder. */
  musicFiles: MusicAsset[] = [];
  /** The loaded file, kept so what the Amplifier does not edit (player rules, music, other objects) is saved back untouched. */
  raw: Json | null = null;
  private listeners: MapListener[] = [];

  constructor(name = 'Untitled map') { this.name = name; }

  layer(id: string): LayerData { return (this.layers[id] ||= new Map()); }
  get(layer: string, key: string): unknown { return this.layers[layer]?.get(key); }
  has(layer: string, key: string): boolean { return !!this.layers[layer]?.has(key); }
  size(layer: string): number { return this.layers[layer]?.size ?? 0; }
  /** Entries in a content type's layer across every editor layer. */
  total(contentLayer: string): number {
    let n = 0;
    for (const [id, data] of Object.entries(this.layers)) if (id === contentLayer || id.startsWith(contentLayer + '@')) n += data.size;
    return n;
  }
  /** Change one value (undefined removes it). All edits go through here so views, undo and the unsaved flag see them. */
  set(layer: string, key: string, value: unknown): void {
    const data = this.layer(layer);
    const before = data.get(key);
    if (before === value || (before !== undefined && value !== undefined && JSON.stringify(before) === JSON.stringify(value))) return;
    if (value === undefined) data.delete(key); else data.set(key, value);
    for (const l of this.listeners) l(layer, key, before, value);
  }
  onChange(fn: MapListener): () => void {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((l) => l !== fn); };
  }
}
