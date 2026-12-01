import type { HistoryEntry } from '../state/history';
import { context2d, type Layer } from '../state/layer';

export function pixelEntry(
  label: string,
  layer: Layer,
  x: number,
  y: number,
  before: ImageData,
  after: ImageData,
): HistoryEntry {
  return {
    label,
    bytes: before.data.byteLength + after.data.byteLength,
    undo: () => context2d(layer.canvas).putImageData(before, x, y),
    redo: () => context2d(layer.canvas).putImageData(after, x, y),
  };
}
