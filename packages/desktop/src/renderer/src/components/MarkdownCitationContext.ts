import { createContext, useContext } from "react";
import type { SessionCitationIndex } from "../lib/citations";

export const MarkdownCitationContext = createContext<SessionCitationIndex | null>(null);

export function useMarkdownCitations(): SessionCitationIndex | null {
  return useContext(MarkdownCitationContext);
}
