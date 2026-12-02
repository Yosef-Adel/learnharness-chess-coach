import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountGamesView } from "./games-view.ts";
import { registerInputs } from "./inputs.ts";
import { registerCodeBlocks, registerToolRenderers } from "./renderers.ts";
import { mountSettings } from "./settings.ts";

const KNIGHT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 20h11"/><path d="M8.5 20c0-3 1.5-4.5 3-6l-2-1.5L7 14l-1.5-1.5L10 6.5 9.5 4c2.5 0 4.5 1 6 3 1.5 2.2 2 5 2 8v5"/><circle cx="12.2" cy="8.6" r=".6" fill="currentColor"/></svg>';

export function activate(ctx: PluginFrontendContext): () => void {
  const registrations: (() => void)[] = [];
  const add = (fn: () => void) => registrations.push(fn);

  add(ctx.registerView({ id: "games", name: "Chess", mount: (container, signal) => mountGamesView(ctx, container, signal) }));
  add(ctx.registerAction({ id: "open-games", name: "Chess", icon: KNIGHT_ICON, run: () => ctx.app.openView("games") }));
  add(ctx.placeAction({ id: "open-games-sidebar", actionId: "open-games", location: "sidebar" }));
  add(ctx.registerSettings((container, signal) => mountSettings(ctx, container, signal)));
  for (const fn of registerCodeBlocks(ctx)) add(fn);
  for (const fn of registerToolRenderers(ctx)) add(fn);
  for (const fn of registerInputs(ctx)) add(fn);

  const dispose = () => {
    for (const fn of registrations.splice(0).reverse()) { try { fn(); } catch { /* keep disposing */ } }
  };
  ctx.cleanup(dispose);
  return dispose;
}
