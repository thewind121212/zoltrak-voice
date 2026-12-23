export type Region = "Bắc" | "Trung" | "Nam" | "Khác";
export type Voice = { id: string; name: string; gender: string; region: Region; style: string; featured: boolean };
type RawVoice = { id: string; name: string; description: string; featured?: boolean | null };

const REGIONS: readonly string[] = ["Bắc", "Trung", "Nam"];

/** VieNeu descriptions read "Nữ · Bắc · Phong cách tự nhiên" (gender · region · style). */
export function parseVoice(raw: RawVoice): Voice {
  const [gender = "", region = "", ...style] = raw.description.split("·").map((s) => s.trim());
  const ok = style.length > 0 && REGIONS.includes(region);
  return {
    id: raw.id,
    name: raw.name,
    gender: ok ? gender : "",
    region: ok ? (region as Region) : "Khác",
    style: ok ? style.join(" · ") : raw.description,
    featured: Boolean(raw.featured),
  };
}

export async function loadVoices(): Promise<Voice[]> {
  const res = await fetch("/v1/voices");
  if (!res.ok) throw new Error(`voices: HTTP ${res.status}`);
  const body: { data: RawVoice[] } = await res.json();
  return body.data
    .map(parseVoice)
    .sort((a, b) => Number(b.featured) - Number(a.featured) || a.name.localeCompare(b.name, "vi"));
}
