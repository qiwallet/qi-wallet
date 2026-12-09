import type { DocGroup, DocPage } from "../types";
import { APP } from "./app";
import { DEVELOPERS } from "./developers";
import { PROTECTION } from "./protection";
import { QUANTUM } from "./quantum";
import { QUANTUM_REWARDS } from "./rewards";
import { START } from "./start";
import { TRADE } from "./trade";

export const GROUPS: DocGroup[] = [
  { title: "Getting started", pages: START },
  { title: "Quantum core", pages: QUANTUM },
  { title: "Protection", pages: PROTECTION },
  { title: "Trade and move", pages: [...TRADE, QUANTUM_REWARDS] },
  { title: "In the app", pages: APP },
  { title: "Developers", pages: DEVELOPERS },
];

export { HOME } from "./start";

export const PAGES: DocPage[] = GROUPS.flatMap((g) => g.pages);

export function groupOf(page: DocPage): string {
  return GROUPS.find((g) => g.pages.includes(page))?.title ?? "";
}
