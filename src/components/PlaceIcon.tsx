import { Box, Cloud, Globe, Monitor, Network, Power, Sparkles, type LucideProps } from "lucide-react";
import type { EffectivePlace } from "@/lib/place";

const ICONS = { cloud: Cloud, vm: Box, local: Monitor, remote: Network, browser: Globe, auto: Sparkles, off: Power } as const;

export function PlaceIcon({ place, ...props }: { place: EffectivePlace } & LucideProps) {
  const Icon = ICONS[place];
  return <Icon {...props} />;
}
