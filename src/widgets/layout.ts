import { useMutation, useQuery } from "convex/react";
import { useCallback, useRef } from "react";
import { api } from "../../convex/_generated/api";
import { DEFAULT_LAYOUT, WIDGETS, newWidget, type WidgetConfig, type WidgetInstance, type WidgetType } from "@shared/widgets";

/** The home layout, saved to Convex with optimistic updates so edits feel local. */
export function useLayout() {
  const widgets = useQuery(api.layouts.get, {});
  const save = useMutation(api.layouts.save).withOptimisticUpdate((store, args) => {
    store.setQuery(api.layouts.get, {}, args.widgets);
  });

  const current = widgets ?? null;
  const currentRef = useRef(current);
  currentRef.current = current;

  const commit = useCallback((next: WidgetInstance[]) => void save({ widgets: next }), [save]);

  const update = useCallback(
    (id: string, change: (widget: WidgetInstance) => WidgetInstance) => {
      const list = currentRef.current;
      if (!list) return;
      commit(list.map((widget) => (widget.id === id ? change(widget) : widget)));
    },
    [commit],
  );

  const remove = useCallback(
    (id: string) => {
      const list = currentRef.current;
      if (!list) return;
      commit(list.filter((widget) => widget.id !== id));
    },
    [commit],
  );

  const add = useCallback(
    (type: WidgetType, config?: Partial<WidgetConfig>) => {
      const base = currentRef.current ?? DEFAULT_LAYOUT;
      const id = `${type}-${Date.now().toString(36)}`;
      commit([...base, newWidget(type, id, config)]);
      return id;
    },
    [commit],
  );

  const cycleSize = useCallback(
    (id: string) => {
      update(id, (widget) => {
        const sizes = WIDGETS[widget.type].sizes;
        const next = sizes[(sizes.indexOf(widget.size) + 1) % sizes.length] ?? sizes[0]!;
        return { ...widget, size: next };
      });
    },
    [update],
  );

  return {
    widgets: current,
    replace: commit,
    update,
    remove,
    add,
    cycleSize,
  };
}
