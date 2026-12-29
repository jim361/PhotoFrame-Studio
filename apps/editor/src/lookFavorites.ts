import { validExternalLut } from './externalLut.ts';
import type { ExternalLutReference } from './externalLut.ts';
import { lookSelectionId } from './filmCatalog.ts';

const storageKey = 'photoframe-look-favorites';
export type FavoriteLut = Pick<ExternalLutReference, 'name' | 'sha256'>;

export function readLookFavorites() {
  const favorites = new Map<string, FavoriteLut | null>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(saved)) return favorites;
    for (const entry of saved as unknown[]) {
      if (typeof entry === 'string' && entry) favorites.set(entry, null);
      else if (entry && typeof entry === 'object' && 'name' in entry && 'sha256' in entry) {
        const reference = { name: entry.name, sha256: entry.sha256, strength: 100 };
        if (validExternalLut(reference)) {
          favorites.set(lookSelectionId(reference), { name: reference.name, sha256: reference.sha256 });
        }
      }
    }
  } catch { /* The look library is still usable without valid local storage. */ }
  return favorites;
}

export function writeLookFavorites(favorites: ReadonlyMap<string, FavoriteLut | null>) {
  localStorage.setItem(storageKey, JSON.stringify([...favorites].map(([id, reference]) => reference ?? id)));
}
