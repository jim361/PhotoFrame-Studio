export function normalizePhotoSearch(value: string): string {
  return value.trim().toLocaleLowerCase().normalize('NFC');
}

export function selectPhotoResults(mode: 'add' | 'replace' | 'remove', selected: readonly string[], results: readonly string[]): string[] {
  if (mode === 'remove') {
    const removed = new Set(results);
    return selected.filter(id => !removed.has(id));
  }
  return mode === 'replace' ? [...results] : [...new Set([...selected, ...results])];
}
