import { useEffect, useState } from "react";

// Brand marks of the services a company connects (ui/public/assets/logos.json, from Simple Icons, CC0-1.0). The marks stay
// their owners' trademarks; they only name the service. Loaded once, when a mark is first shown; until then, initials.

type Logos = Record<string, [string, string]>;
let logos: Logos | null = null;
let loading: Promise<Logos> | null = null;

function load(): Promise<Logos> {
  loading ??= fetch("/assets/logos.json").then((r) => (r.ok ? r.json() : { logos: {} })).then((d: { logos?: Logos }) => (logos = d.logos ?? {}))
    .catch(() => (logos = {}));
  return loading;
}

/** Lowercase service name -> [brand colour, SVG path on a 24×24 grid]. */
export function useLogos(): Logos {
  const [now, setNow] = useState<Logos>(logos ?? {});
  useEffect(() => {
    if (!logos) void load().then(setNow);
  }, []);
  return now;
}
