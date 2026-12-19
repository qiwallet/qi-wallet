import type { ReactNode } from "react";

export type DocStatus = "Live" | "Deployed" | "Rehearsal" | "Testnet" | "Next" | "Planned";

export interface DocSection {
  h: string;
  body: ReactNode;
}

export interface DocPage {
  slug: string;
  title: string;
  lead: string;
  status?: DocStatus;
  keywords?: string;
  sections: DocSection[];
}

export interface DocGroup {
  title: string;
  pages: DocPage[];
}

export function sectionId(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}
