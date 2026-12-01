import type { ClientAtlasError } from "@/lib/atlas-mappers";

/** Button and error-box classes shared by `run-actions.tsx` and the pages that use it. */
export const BUTTON_BASE =
  "inline-flex items-center justify-center rounded border px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest transition disabled:cursor-not-allowed disabled:opacity-40";

export const BUTTON_TONES = {
  primary: "border-primary bg-primary text-primary-foreground shadow-sm hover:bg-primary/90",
  danger: "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20",
  neutral: "border-border bg-secondary/30 text-foreground hover:bg-secondary",
} as const;

export type ButtonTone = keyof typeof BUTTON_TONES;

export function errorTone(kind: ClientAtlasError["kind"]): string {
  return kind === "forbidden"
    ? "border-accent/40 bg-accent/10 text-accent"
    : "border-destructive/30 bg-destructive/10 text-destructive";
}
