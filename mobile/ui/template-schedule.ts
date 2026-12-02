export function isPresetClockTime(time: string): boolean {
  return time.length === 5 && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time);
}

export function nextPresetStart(time: string | undefined, now = new Date()): string {
  if (!time || !isPresetClockTime(time)) return "";
  const [hour, minute] = time.split(":").map(Number);
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const today = new Date(year, month, day, hour, minute);
  const next = today > now ? today : new Date(year, month, day + 1, hour, minute);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}T${pad(next.getHours())}:${pad(next.getMinutes())}`;
}
