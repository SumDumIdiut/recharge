/**
 * Node files - the share mechanism for custom nodes (docs/node-system.md §6).
 *
 * A node file is JSON only, never code. `serializeNodesFile` writes a tagged wrapper around one or more
 * manifests; `parseNodesFile` reads a file someone shared and runs every manifest back through the same
 * untrusted-data validator the editor and game use (`parseManifest`), so a downloaded file can only ever
 * yield safe, whitelisted-behaviour nodes. Malformed or unknown-behaviour pieces are reported and skipped,
 * never fatal. Pure functions: no DOM, no I/O - the panel wires these to a file picker and a download.
 */
import { parseManifest, type NodeManifest } from './manifest.js';

export const NODES_FILE_FORMAT = 'recharge-nodes';
export const NODES_FILE_VERSION = 1;

export interface NodesFile {
  format: typeof NODES_FILE_FORMAT;
  version: number;
  nodes: NodeManifest[];
}

export interface ParseNodesResult {
  /** Valid manifests, de-duplicated by id (a later entry with the same id wins). */
  nodes: NodeManifest[];
  /** Non-fatal problems: skipped entries and per-node validation warnings, for the user to see. */
  warnings: string[];
  /** Set only when nothing usable could be read (bad JSON, wrong shape): the file is rejected. */
  fatal?: string;
}

/** Serialise nodes into a shareable file (pretty-printed). */
export function serializeNodesFile(nodes: NodeManifest[]): string {
  const file: NodesFile = { format: NODES_FILE_FORMAT, version: NODES_FILE_VERSION, nodes };
  return JSON.stringify(file, null, 2);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Pull the list of candidate manifests out of whatever shape the file holds. */
function candidates(root: unknown): unknown[] | null {
  if (Array.isArray(root)) return root; // a bare array of manifests
  if (isObj(root)) {
    if (Array.isArray(root.nodes)) return root.nodes; // the tagged wrapper
    if (typeof root.id === 'string') return [root]; // a single bare manifest
  }
  return null;
}

/**
 * Validate a node file's text. Each candidate goes through `parseManifest`; ones that yield a manifest are
 * kept (their own non-fatal warnings are surfaced), ones that don't are skipped with a reason. Duplicate ids
 * within the file collapse to the last occurrence.
 */
export function parseNodesFile(text: string): ParseNodesResult {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { nodes: [], warnings: [], fatal: 'That file is not valid JSON.' };
  }

  const list = candidates(root);
  if (!list) return { nodes: [], warnings: [], fatal: 'That is not a node file.' };
  if (list.length === 0) return { nodes: [], warnings: [], fatal: 'The file has no nodes in it.' };

  const byId = new Map<string, NodeManifest>();
  const warnings: string[] = [];
  list.forEach((raw, i) => {
    const { manifest, errors } = parseManifest(raw);
    const where = isObj(raw) && typeof raw.id === 'string' ? `"${raw.id}"` : `node ${i + 1}`;
    if (!manifest) {
      warnings.push(`Skipped ${where}: ${errors[0] || 'could not be read'}.`);
      return;
    }
    if (byId.has(manifest.id)) warnings.push(`${where} appears more than once; kept the last one.`);
    for (const e of errors) warnings.push(`${where}: ${e}.`);
    byId.set(manifest.id, manifest);
  });

  const nodes = [...byId.values()];
  if (nodes.length === 0 && !warnings.length) warnings.push('No usable nodes were found in that file.');
  return { nodes, warnings };
}
