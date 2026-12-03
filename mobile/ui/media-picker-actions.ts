import type { Format, Media, Picks } from "./media";

export type MediaGroupEntry = [string, Format[]];

export function countSelectedMediaGroups(entries: readonly MediaGroupEntry[], picks: Picks): number {
  let count = 0;
  for (const [group] of entries) {
    if ((picks[group] ?? -1) >= 0) count++;
  }
  return count;
}

export function selectAllMediaGroups(entries: readonly MediaGroupEntry[], picks: Picks): Picks {
  const next: Picks = { ...picks };
  for (const [group, formats] of entries) {
    if (!formats.length) continue;
    if ((next[group] ?? -1) < 0) next[group] = formats[0].id;
  }
  return next;
}

export function invertMediaGroups(entries: readonly MediaGroupEntry[], picks: Picks): Picks {
  const next: Picks = { ...picks };
  for (const [group, formats] of entries) {
    if (!formats.length) continue;
    next[group] = (picks[group] ?? -1) >= 0 ? -1 : formats[0].id;
  }
  return next;
}

export function selectFirstMediaGroupOnly(entries: readonly MediaGroupEntry[], picks: Picks): Picks {
  const next: Picks = { ...picks };
  entries.forEach(([group, formats], index) => {
    if (!formats.length) return;
    if (index === 0) {
      next[group] = (picks[group] ?? -1) >= 0 ? picks[group] : formats[0].id;
    } else {
      next[group] = -1;
    }
  });
  return next;
}

export function selectEpisodesMatching(
  allEpisodes: Media["episodes"],
  visibleEpisodes: Media["episodes"],
  selectedIds: readonly string[],
): string[] {
  if (visibleEpisodes.length === allEpisodes.length) {
    return allEpisodes.map(e => e.id);
  }
  const chosen = new Set(selectedIds);
  for (const ep of visibleEpisodes) chosen.add(ep.id);
  return allEpisodes.filter(e => chosen.has(e.id)).map(e => e.id);
}

export function invertEpisodesMatching(
  allEpisodes: Media["episodes"],
  visibleEpisodes: Media["episodes"],
  selectedIds: readonly string[],
): string[] {
  const chosen = new Set(selectedIds);
  for (const ep of visibleEpisodes) {
    if (chosen.has(ep.id)) chosen.delete(ep.id);
    else chosen.add(ep.id);
  }
  return allEpisodes.filter(e => chosen.has(e.id)).map(e => e.id);
}

export function selectCurrentEpisodeOnly(episodes: Media["episodes"]): string[] {
  const current = episodes.find(e => e.current) ?? episodes[0];
  return current ? [current.id] : [];
}

export function selectFirstNEpisodes(episodes: Media["episodes"], limit = 10): string[] {
  return episodes.slice(0, Math.max(0, limit)).map(e => e.id);
}
