export interface Release {
  version: string;
  date: string | null;
  notes: string[];
}
export function readChangelog(file?: string): Release[];
export function upcoming(text: string): string[];
