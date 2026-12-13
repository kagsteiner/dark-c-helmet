// User settings, stored on this device.
import { applyBoardTheme, DEFAULT_THEME, findTheme } from "./board-themes.ts";
import { load, save } from "./storage.ts";

export type Theme = "system" | "light" | "dark";

export interface Settings {
  /** Engine threads and hash size; null: the default for this device. */
  threads: number | null;
  hashMb: number | null;
  /** Clicking only the target square moves the one piece that can go there. */
  targetOnly: boolean;
  theme: Theme;
  /** Merge a newer master opening book without asking. */
  autoMergeMaster: boolean;
  /** Board colours: an id from BOARD_THEMES, or "custom" (made from boardColor). */
  boardTheme: string;
  boardColor: string;
  /** When the player last chose board colours or the two toggles below (ms since 1970);
   *  synced, the newest wins. */
  boardChanged?: number;
  /** Show the file and rank letters on the board. */
  showCoords: boolean;
  /** Show the clues on the board: legal-move dots and the king in check. */
  showClues: boolean;
}

const KEY = "settings";
let current: Settings = {
  threads: null,
  hashMb: null,
  targetOnly: true,
  theme: "system",
  autoMergeMaster: false,
  boardTheme: DEFAULT_THEME,
  boardColor: "#5b8fb0",
  showCoords: true,
  showClues: true,
};

export async function loadSettings(): Promise<Settings> {
  current = { ...current, ...(await load<Partial<Settings>>(KEY)) };
  applyTheme();
  return current;
}

export function settings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch };
  save(KEY, current);
  applyTheme();
}

function applyTheme(): void {
  const root = document.documentElement;
  if (current.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = current.theme;
  applyBoardDisplay(current.showCoords, current.showClues);
  applyBoardTheme(findTheme(current.boardTheme, current.boardColor));
}

/** Coordinates and clues on or off; board.css reads these, so every board follows at once. */
export function applyBoardDisplay(coords: boolean, clues: boolean): void {
  const root = document.documentElement;
  if (coords) delete root.dataset.noCoords;
  else root.dataset.noCoords = "";
  if (clues) delete root.dataset.noClues;
  else root.dataset.noClues = "";
}
