import { SensorType, useAnimatedSensor, type SharedValue } from "react-native-reanimated";

export type Movement = Pick<SharedValue<{ readonly x: number; readonly y: number }>, "get">;

/** How hard the phone is being moved, in m/s² without gravity: x to the right of the screen, y to its top. All zero without a sensor. */
export function useMovement(): Movement {
  return useAnimatedSensor(SensorType.ACCELEROMETER, { interval: 16 }).sensor;
}
