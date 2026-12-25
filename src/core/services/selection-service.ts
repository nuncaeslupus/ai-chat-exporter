/**
 * Selection Service
 * Handles selection state management for Q&A pairs
 */

import type { QAPair } from '../types/conversation';

/**
 * Service for managing selection state of Q&A pairs
 */
export class SelectionService {
  /**
   * Toggle selection state of a specific pair
   */
  static toggleSelection(pairs: QAPair[], id: string): QAPair[] {
    return pairs.map((pair) =>
      pair.id === id ? { ...pair, selected: !pair.selected } : { ...pair }
    );
  }

  /**
   * Select all pairs
   */
  static selectAll(pairs: QAPair[]): QAPair[] {
    return pairs.map((pair) => ({ ...pair, selected: true }));
  }

  /**
   * Deselect all pairs
   */
  static deselectAll(pairs: QAPair[]): QAPair[] {
    return pairs.map((pair) => ({ ...pair, selected: false }));
  }

  /**
   * Get only the selected pairs
   */
  static getSelectedPairs(pairs: QAPair[]): QAPair[] {
    return pairs.filter((pair) => pair.selected);
  }

  /**
   * Get count of selected pairs
   */
  static getSelectionCount(pairs: QAPair[]): number {
    return pairs.filter((pair) => pair.selected).length;
  }

  /**
   * Check if all pairs are selected
   */
  static isAllSelected(pairs: QAPair[]): boolean {
    if (pairs.length === 0) {
      return true;
    }
    return pairs.every((pair) => pair.selected);
  }

  /**
   * Check if no pairs are selected
   */
  static isNoneSelected(pairs: QAPair[]): boolean {
    return pairs.every((pair) => !pair.selected);
  }

  /**
   * Give each pair an id derived from its content, stable across re-parses
   * (the parsers' own ids are random per parse): a short hash of the user
   * turn's text plus its occurrence number among pairs with the same hash, so
   * two questions whose hashes collide still get different ids.
   * Appending a pair leaves every earlier id unchanged; a pair whose question
   * changed gets a new id, so a stale selection never matches it.
   */
  static assignStableIds(pairs: QAPair[]): QAPair[] {
    const seen = new Map<string, number>();
    return pairs.map((pair) => {
      const hash = hashText(pair.question.content);
      const occurrence = seen.get(hash) ?? 0;
      seen.set(hash, occurrence + 1);
      return { ...pair, id: `p-${hash}-${occurrence}` };
    });
  }
}

/** FNV-1a 32-bit, hex. Not cryptographic: it only has to tell turns apart. */
function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
