import { useState, type Ref } from "react";
import { TextInput, type TextInputProps } from "react-native";
import { TOUCH, corner, font, useColors } from "@/theme";

/** A box to type in. The outline darkens while it has the keyboard. */
export function Field({ style, onFocus, onBlur, ref, ...props }: TextInputProps & { ref?: Ref<React.ComponentRef<typeof TextInput>> }) {
  const c = useColors();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      ref={ref}
      placeholderTextColor={c.meta}
      selectionColor={c.coral}
      cursorColor={c.fg}
      {...props}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={[
        { minHeight: TOUCH, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: focused ? c.fg : c.input, backgroundColor: c.bg, color: c.fg, fontFamily: font.regular, fontSize: 16 },
        corner,
        style,
      ]}
    />
  );
}
