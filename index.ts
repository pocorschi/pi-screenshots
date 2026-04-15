import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, ImageContent } from "@mariozechner/pi-coding-agent";
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@mariozechner/pi-tui";

interface ScreenshotsConfig {
  folders?: string | string[];
  maxItems?: number;
  extensions?: string[];
}

interface ScreenshotItem {
  path: string;
  name: string;
  mtimeMs: number;
  size: number;
}

const CONFIG_KEY = "pi-screenshots";
const DEFAULT_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];
const DEFAULT_MAX_ITEMS = 200;
const LIST_HEIGHT = 14;
const MIN_BOX_WIDTH = 28;
const MAX_BOX_WIDTH = 110;
const META_RESERVED_WIDTH = 18;

function expandPath(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

function getSettingsPath(): string {
  return join(homedir(), ".pi", "agent", "settings.json");
}

function defaultScreenshotFolders(): string[] {
  if (process.platform === "darwin") {
    return ["~/Desktop", "~/Documents/Screenshots"];
  }
  if (process.platform === "win32") {
    return ["~/Pictures/Screenshots", "~/OneDrive/Pictures/Screenshots", "~/Desktop"];
  }
  return ["~/Pictures/Screenshots", "~/Pictures", "~/Desktop"];
}

function normalizeFolders(value: ScreenshotsConfig["folders"]): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return raw.map((item) => item.trim()).filter(Boolean);
}

function loadConfig(): { config?: ScreenshotsConfig; error?: string } {
  const settingsPath = getSettingsPath();
  if (!existsSync(settingsPath)) {
    return { config: { folders: defaultScreenshotFolders() } };
  }

  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
    const config = (raw?.[CONFIG_KEY] as ScreenshotsConfig | undefined) ?? {};
    if (typeof config !== "object") {
      return { error: `Invalid ${CONFIG_KEY} config in ${settingsPath}.` };
    }

    const folders = normalizeFolders(config.folders);
    return {
      config: {
        ...config,
        folders: folders.length > 0 ? folders : defaultScreenshotFolders(),
      },
    };
  } catch (error) {
    return { error: `Could not parse ${settingsPath}: ${(error as Error).message}` };
  }
}

function normalizeExtensions(config: ScreenshotsConfig): string[] {
  const list = Array.isArray(config.extensions) && config.extensions.length > 0 ? config.extensions : DEFAULT_EXTENSIONS;
  return list.map((item) => item.trim().toLowerCase()).filter(Boolean).map((item) => (item.startsWith(".") ? item : `.${item}`));
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeTime(mtimeMs: number): string {
  const delta = Date.now() - mtimeMs;
  const minutes = Math.floor(delta / 60000);
  const hours = Math.floor(delta / 3600000);
  const days = Math.floor(delta / 86400000);
  if (days > 0) return days === 1 ? "yesterday" : `${days}d ago`;
  if (hours > 0) return hours === 1 ? "1h ago" : `${hours}h ago`;
  if (minutes > 0) return minutes === 1 ? "1m ago" : `${minutes}m ago`;
  return "just now";
}

function getMimeType(path: string): string {
  const ext = extname(path).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function discoverScreenshots(config: ScreenshotsConfig): { folderLabel?: string; items?: ScreenshotItem[]; error?: string } {
  const folders = [...new Set(normalizeFolders(config.folders).map((folder) => resolve(expandPath(folder))))];
  const existingFolders = folders.filter((folder) => existsSync(folder));
  if (existingFolders.length === 0) {
    return { error: `No screenshot folders found. Checked: ${folders.join(", ")}` };
  }

  const extensions = new Set(normalizeExtensions(config));
  const maxItems = typeof config.maxItems === "number" && config.maxItems > 0 ? config.maxItems : DEFAULT_MAX_ITEMS;

  try {
    const items = existingFolders
      .flatMap((folder) =>
        readdirSync(folder)
          .filter((name: string) => extensions.has(extname(name).toLowerCase()))
          .map((name: string) => {
            const path = join(folder, name);
            try {
              const stat = statSync(path);
              if (!stat.isFile()) return null;
              return {
                path,
                name,
                mtimeMs: stat.mtimeMs,
                size: stat.size,
              } satisfies ScreenshotItem;
            } catch {
              return null;
            }
          })
          .filter((item: ScreenshotItem | null): item is ScreenshotItem => item !== null)
      )
      .sort((a: ScreenshotItem, b: ScreenshotItem) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
      .slice(0, maxItems);

    const folderLabel = existingFolders.length === 1 ? existingFolders[0] : `${existingFolders.length} folders`;
    return { folderLabel, items };
  } catch (error) {
    return { error: `Could not read screenshot folders: ${(error as Error).message}` };
  }
}

function padRight(text: string, width: number): string {
  const w = visibleWidth(text);
  if (w >= width) return text;
  return text + " ".repeat(width - w);
}

function renderTextBlock(text: string, width: number): string[] {
  const wrapped = wrapTextWithAnsi(text, width);
  return wrapped.length > 0 ? wrapped : [""];
}

export default function piScreenshots(pi: ExtensionAPI) {
  let stagedImages: ImageContent[] = [];
  let stagedPaths: string[] = [];

  async function openSystemPreview(path: string, ctx: ExtensionContext): Promise<void> {
    try {
      if (process.platform === "darwin") {
        await pi.exec("sh", ["-c", "nohup qlmanage -p \"$1\" >/dev/null 2>&1 &", "--", path]);
        return;
      }

      if (process.platform === "win32") {
        try {
          await pi.exec("powershell", ["-NoProfile", "-Command", "Start-Process -FilePath $args[0]", path]);
        } catch {
          await pi.exec("cmd", ["/c", "start", "", path]);
        }
        return;
      }

      await pi.exec("sh", ["-c", "nohup xdg-open \"$1\" >/dev/null 2>&1 &", "--", path]);
    } catch (error) {
      ctx.ui.notify(`System preview failed: ${(error as Error).message}`, "warning");
    }
  }

  function updateWidget(ctx: ExtensionContext): void {
    if (stagedPaths.length === 0) {
      ctx.ui.setWidget("pi-screenshots-staged", undefined);
      return;
    }
    const count = stagedPaths.length;
    ctx.ui.setWidget(
      "pi-screenshots-staged",
      [`📸 ${count} screenshot${count === 1 ? "" : "s"} staged • /ss-clear to clear`],
      { placement: "belowEditor" }
    );
  }

  async function stageSelections(paths: string[]): Promise<{ added: number; failed: number }> {
    const existing = new Set(stagedPaths);
    const deduped = [...new Set(paths)].filter((path) => !existing.has(path));
    let added = 0;
    let failed = 0;

    for (const path of deduped) {
      try {
        const mimeType = getMimeType(path);
        const data = (await readFile(path)).toString("base64");
        stagedImages.push({ type: "image", mimeType, data });
        stagedPaths.push(path);
        added += 1;
      } catch {
        failed += 1;
      }
    }

    return { added, failed };
  }

  function clearStaged(ctx: ExtensionContext, notify = true): void {
    const count = stagedPaths.length;
    stagedImages = [];
    stagedPaths = [];
    updateWidget(ctx);
    if (notify) ctx.ui.notify(count > 0 ? `Cleared ${count} staged screenshot${count === 1 ? "" : "s"}.` : "No staged screenshots.", "info");
  }

  pi.on("input", (event, ctx) => {
    if (stagedImages.length === 0) return { action: "continue" as const };

    const outgoingImages = [...stagedImages];
    stagedImages = [];
    stagedPaths = [];
    updateWidget(ctx);

    return {
      action: "transform" as const,
      text: event.text,
      images: [...(event.images ?? []), ...outgoingImages],
    };
  });

  async function showPicker(ctx: ExtensionContext): Promise<void> {
    const loaded = loadConfig();
    if (loaded.error || !loaded.config) {
      ctx.ui.notify(loaded.error ?? "Missing config.", "warning");
      return;
    }

    const result = discoverScreenshots(loaded.config);
    if (result.error || !result.items || !result.folderLabel) {
      ctx.ui.notify(result.error ?? "Could not load screenshots.", "warning");
      return;
    }

    const items = result.items;
    const folder = result.folderLabel;

    if (items.length === 0) {
      ctx.ui.notify(`No screenshots found in ${folder}`, "warning");
      return;
    }

    const selected = new Set<string>();
    let current = 0;
    let scroll = 0;

    const picked = await ctx.ui.custom<string[] | null>(
      (tui, theme, _kb, done) => {

        const move = (delta: number): void => {
          const next = Math.max(0, Math.min(items.length - 1, current + delta));
          if (next === current) return;
          current = next;
          if (current < scroll) scroll = current;
          if (current >= scroll + LIST_HEIGHT) scroll = current - LIST_HEIGHT + 1;
        };

        const toggle = (): void => {
          const item = items[current];
          if (!item) return;
          if (selected.has(item.path)) selected.delete(item.path);
          else selected.add(item.path);
        };

        const finish = (value: string[] | null): void => {
          done(value);
        };

        return {
          async handleInput(data: string) {
            if (matchesKey(data, Key.up)) {
              move(-1);
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.down)) {
              move(1);
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.space)) {
              toggle();
              tui.requestRender();
              return;
            }
            if (data === "p" || data === "P") {
              const item = items[current];
              if (item) await openSystemPreview(item.path, ctx);
              return;
            }
            if (matchesKey(data, Key.enter)) {
              finish([...selected]);
              return;
            }
            if (matchesKey(data, Key.escape)) {
              finish(null);
            }
          },
          invalidate() {},
          render(width: number): string[] {
            const boxWidth = Math.max(MIN_BOX_WIDTH, Math.min(width, MAX_BOX_WIDTH));
            const leftPad = " ".repeat(Math.max(0, Math.floor((width - boxWidth) / 2)));
            const contentWidth = boxWidth - 2;
            const border = (line: string) => theme.fg("accent", line);
            const lines: string[] = [];
            const frame = (line: string) => leftPad + line;
            const fullRow = (text: string) => frame(border("│") + padRight(text, contentWidth) + border("│"));

            lines.push(frame(border(`╭${"─".repeat(contentWidth)}╮`)));
            lines.push(fullRow(theme.fg("accent", theme.bold("pi-screenshots"))));
            lines.push(fullRow(theme.fg("dim", `${folder} • ${items.length} files • newest first`)));
            lines.push(frame(border(`├${"─".repeat(contentWidth)}┤`)));

            for (let row = 0; row < LIST_HEIGHT; row += 1) {
              let line = "";
              const item = items[scroll + row];
              if (item) {
                const cursor = scroll + row === current ? theme.fg("accent", "▸") : " ";
                const marker = selected.has(item.path) ? theme.fg("success", "[x]") : theme.fg("dim", "[ ]");
                const meta = theme.fg("dim", `${relativeTime(item.mtimeMs)} • ${humanSize(item.size)}`);
                const nameWidth = Math.max(8, contentWidth - META_RESERVED_WIDTH);
                line = truncateToWidth(`${cursor} ${marker} ${truncateToWidth(item.name, nameWidth)} ${meta}`, contentWidth);
              }
              lines.push(fullRow(line));
            }

            const footer = selected.size > 0
              ? theme.fg("success", `${selected.size} selected`) + theme.fg("dim", " • space toggle • p preview • enter stage • esc cancel")
              : theme.fg("warning", "Select with space") + theme.fg("dim", " • p preview • enter stage • esc cancel");
            lines.push(frame(border(`├${"─".repeat(contentWidth)}┤`)));
            for (const footerLine of renderTextBlock(footer, contentWidth)) {
              lines.push(fullRow(footerLine));
            }
            lines.push(frame(border(`╰${"─".repeat(contentWidth)}╯`)));
            return lines;
          },
        };
      },
      {
        overlay: true,
        overlayOptions: {
          width: "88%",
          maxWidth: 140,
          minWidth: 76,
          maxHeight: "90%",
          anchor: "center",
        },
      }
    );

    if (!picked || picked.length === 0) return;

    const staged = await stageSelections(picked);
    updateWidget(ctx);

    if (staged.added > 0 && staged.failed > 0) {
      ctx.ui.notify(`Staged ${staged.added}. Failed ${staged.failed}. Type prompt, then send.`, "warning");
      return;
    }
    if (staged.added > 0) {
      ctx.ui.notify(`Staged ${staged.added} screenshot${staged.added === 1 ? "" : "s"}. Type prompt, then send.`, "info");
      return;
    }
    ctx.ui.notify("Could not stage selected screenshots.", "warning");
  }

  pi.registerCommand("ss", {
    description: "Open screenshot picker",
    handler: async (_args, ctx) => {
      await showPicker(ctx);
    },
  });

  pi.registerCommand("screenshots", {
    description: "Open screenshot picker",
    handler: async (_args, ctx) => {
      await showPicker(ctx);
    },
  });

  pi.registerCommand("ss-clear", {
    description: "Clear staged screenshots",
    handler: async (_args, ctx) => {
      clearStaged(ctx);
    },
  });

  pi.registerShortcut(Key.ctrlAlt("s"), {
    description: "Open screenshot picker",
    handler: async (ctx) => {
      await showPicker(ctx);
    },
  });
}
