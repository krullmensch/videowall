import type { Clip } from '@videowand/shared';
import { describe, expect, it } from 'vitest';
import { applyClipEdit, selectedSyncGroup } from '../src/lib/timelineOps';

const clip = (id: string, bereich: Clip['bereich'], start = 0, dauer = 12, assetId = 'v'): Clip => ({
  id,
  assetId,
  bereich,
  start,
  dauer,
  einpassung: 'füllen',
  projektion: 'monitor',
});
const group = [clip('a', 1), clip('b', 2), clip('c', 3)];

describe('applyClipEdit', () => {
  it('ändert die Länge einer intakten Synchron-Gruppe gemeinsam', () => {
    expect(applyClipEdit(group, { ...group[0], dauer: 16 })?.map((c) => c.dauer)).toEqual([16, 16, 16]);
  });

  it('trennt mit einzeln und lässt eine getrennte Gruppe danach getrennt', () => {
    const split = applyClipEdit(group, { ...group[0], dauer: 16 }, { einzeln: true })!;
    expect(split.map((c) => c.dauer)).toEqual([16, 12, 12]);
    expect(applyClipEdit(split, { ...split[1], dauer: 5 })?.map((c) => c.dauer)).toEqual([16, 5, 12]);
  });

  it('gibt andere Änderungen nicht weiter', () => {
    const next = applyClipEdit(group, { ...group[0], einpassung: 'einpassen' })!;
    expect(next.map((c) => c.einpassung)).toEqual(['einpassen', 'füllen', 'füllen']);
  });

  it('lehnt ab, wenn auf einem anderen Monitor ein Clip im Weg ist', () => {
    expect(applyClipEdit([...group, clip('d', 3, 12, 4, 'x')], { ...group[0], dauer: 16 })).toBeNull();
  });
});

describe('selectedSyncGroup', () => {
  it('erkennt nur eine vollständig ausgewählte, intakte Gruppe', () => {
    expect(selectedSyncGroup(group, ['c', 'a', 'b'])?.length).toBe(3);
    expect(selectedSyncGroup(group, ['a', 'b'])).toBeNull();
    expect(selectedSyncGroup([clip('a', 1, 0, 16), group[1], group[2]], ['a', 'b', 'c'])).toBeNull();
  });
});
