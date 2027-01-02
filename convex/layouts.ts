import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { optionalOwner, requireOwner } from "./lib/owner";
import { widgetValidator } from "./validators";
import { DEFAULT_LAYOUT, MAX_WIDGETS, sanitizeWidget, type WidgetInstance } from "../shared/widgets";

async function layoutFor(ctx: QueryCtx, owner: string): Promise<WidgetInstance[]> {
  const layout = await ctx.db
    .query("layouts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .unique();
  return layout === null ? DEFAULT_LAYOUT : layout.widgets;
}

export const get = query({
  args: {},
  handler: async (ctx): Promise<WidgetInstance[] | null> => {
    const owner = await optionalOwner(ctx);
    return owner === null ? null : await layoutFor(ctx, owner);
  },
});

async function saveFor(ctx: MutationCtx, owner: string, input: WidgetInstance[]) {
  const seen = new Set<string>();
  const widgets = input
    .map(sanitizeWidget)
    .filter((widget): widget is WidgetInstance => {
      if (widget === null || seen.has(widget.id)) return false;
      seen.add(widget.id);
      return true;
    })
    .slice(0, MAX_WIDGETS);
  const existing = await ctx.db
    .query("layouts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .unique();
  if (existing === null) {
    await ctx.db.insert("layouts", { owner, widgets, updatedAt: Date.now() });
  } else {
    await ctx.db.patch("layouts", existing._id, { widgets, updatedAt: Date.now() });
  }
}

export const save = mutation({
  args: { widgets: v.array(widgetValidator) },
  handler: async (ctx, args) => saveFor(ctx, await requireOwner(ctx), args.widgets),
});

// The MCP server has already verified who is calling, so these take the owner directly.

export const getInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args): Promise<WidgetInstance[]> => layoutFor(ctx, args.owner),
});

export const saveInternal = internalMutation({
  args: { owner: v.string(), widgets: v.array(widgetValidator) },
  handler: async (ctx, args) => saveFor(ctx, args.owner, args.widgets),
});

/** Dev helper: drops saved layouts so everyone falls back to the default. */
export const resetAllInternal = internalMutation({
  args: {},
  handler: async (ctx) => {
    const layouts = await ctx.db.query("layouts").take(100);
    for (const layout of layouts) await ctx.db.delete("layouts", layout._id);
    return layouts.length;
  },
});

/** Dev helper: collapses every Platform mix widget into one Lines chart where the first one sat. */
export const collapseMixInternal = internalMutation({
  args: {},
  handler: async (ctx) => {
    const layouts = await ctx.db.query("layouts").take(100);
    for (const layout of layouts) {
      const first = layout.widgets.findIndex((widget) => widget.type === "mix");
      if (first < 0) continue;
      const kept = layout.widgets.filter((widget) => widget.type !== "mix");
      const lines: WidgetInstance = { id: `mix-lines-${Date.now().toString(36)}`, type: "mix", size: "xl", config: { metric: "views", range: 7, platform: "all", chart: "lines" } };
      kept.splice(Math.min(first, kept.length), 0, lines);
      await ctx.db.patch("layouts", layout._id, { widgets: kept, updatedAt: Date.now() });
    }
    return layouts.length;
  },
});
