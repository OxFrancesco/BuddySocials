import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useReducedMotion, type AnimatedRef } from "react-native-reanimated";
import Sortable from "react-native-sortables";
import { WIDGETS, WIDGET_SIZES, type WidgetInstance } from "@shared/widgets";
import { useAppWidth } from "@/lib/hooks";
import { Icon, type IconName } from "@/ui/icon";
import { PAD, RAIL, TOUCH, WIDE, corner, motion, useColors } from "@/theme";
import { Widget, tileSize, type Cell } from "./registry";

export const GRID_PAD = PAD;

/** `rail`: the grid stands beside the side rail, so it has that much less room when the Fold is open. */
export function useGridCell({ rail = false }: { rail?: boolean } = {}): Cell {
  const width = useAppWidth();
  return useMemo(() => {
    const wide = width >= WIDE;
    const cols = wide ? 4 : 2;
    const gap = 12;
    const room = width - (wide && rail ? RAIL : 0) - GRID_PAD * 2;
    const cell = Math.floor((room - gap * (cols - 1)) / cols);
    const rowHeight = Math.round(Math.min(Math.max(cell * 0.92, 142), 210));
    return { cell, rowHeight, gap, cols };
  }, [rail, width]);
}

function TileButton({ icon, onTap, testID, label }: { icon: IconName; onTap: () => void; testID: string; label: string }) {
  const c = useColors();
  return (
    <Sortable.Touchable
      onTap={() => {
        void Haptics.selectionAsync();
        onTap();
      }}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[{ width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center", backgroundColor: c.popover, borderWidth: 1, borderColor: c.border }, corner]}
    >
      <Icon name={icon} size={20} />
    </Sortable.Touchable>
  );
}

export const WidgetGrid = memo(function WidgetGrid({
  widgets,
  editing,
  scrollRef,
  onReorder,
  onRemove,
  onCycleSize,
}: {
  widgets: WidgetInstance[];
  editing: boolean;
  scrollRef: AnimatedRef<Animated.ScrollView>;
  onReorder: (next: WidgetInstance[]) => void;
  onRemove: (id: string) => void;
  onCycleSize: (id: string) => void;
}) {
  const grid = useGridCell({ rail: true });
  const reduced = useReducedMotion();

  return (
    <Sortable.Flex
      gap={grid.gap}
      paddingHorizontal={GRID_PAD}
      paddingTop={4}
      paddingBottom={GRID_PAD}
      sortEnabled={editing}
      scrollableRef={scrollRef}
      dragActivationDelay={150}
      activeItemScale={reduced ? 1 : 1.02}
      inactiveItemOpacity={0.6}
      onDragStart={() => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)}
      onDragEnd={({ order }) => onReorder(order(widgets))}
    >
      {widgets.map((widget) => {
        const size = tileSize(widget, grid);
        const resizable = WIDGETS[widget.type].sizes.length > 1;
        // Three buttons of 44 only just fit the narrowest tile, so there they stand close together.
        const inset = size.cols === 1 ? 3 : 8;
        return (
          <View key={widget.id} style={{ width: size.width, height: size.height }}>
            <Animated.View
              pointerEvents={editing ? "none" : "auto"}
              style={{ opacity: editing ? 0.35 : 1, transitionProperty: ["opacity"], transitionDuration: motion.ui, transitionTimingFunction: "ease-out" }}
            >
              <Widget widget={widget} grid={grid} />
            </Animated.View>
            {editing ? (
              <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
                <View pointerEvents="box-none" style={{ position: "absolute", left: inset, right: inset, bottom: inset, flexDirection: "row", gap: size.cols === 1 ? 0 : 6 }}>
                  {resizable ? (
                    <TileButton testID={`resize-${widget.id}`} icon="size" label={`Size ${WIDGET_SIZES[widget.size].label}, tap to change`} onTap={() => onCycleSize(widget.id)} />
                  ) : null}
                  <View pointerEvents="none" style={{ flex: 1 }} />
                  <TileButton testID={`edit-${widget.id}`} icon="pencil" label={`Edit ${WIDGETS[widget.type].title}`} onTap={() => router.push({ pathname: "/widget/[id]", params: { id: widget.id } })} />
                  <TileButton testID={`remove-${widget.id}`} icon="cross" label="Remove widget" onTap={() => onRemove(widget.id)} />
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </Sortable.Flex>
  );
});
