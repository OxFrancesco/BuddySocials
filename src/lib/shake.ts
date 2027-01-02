import { Platform } from "react-native";
import { SensorType, useAnimatedSensor, useDerivedValue, type SharedValue } from "react-native-reanimated";

export type Movement = Pick<SharedValue<{ readonly x: number; readonly y: number }>, "get">;

const config = { interval: 16 };

/** Android reports the movement without gravity, and Reanimated turns its sign around. */
function useAndroidMovement(): Movement {
  const { sensor } = useAnimatedSensor(SensorType.ACCELEROMETER, config);
  return useDerivedValue(() => ({ x: -sensor.get().x, y: -sensor.get().y }));
}

/** On iOS gravity is part of it, and comes off here. */
function useAppleMovement(): Movement {
  const { sensor } = useAnimatedSensor(SensorType.ACCELEROMETER, config);
  const { sensor: gravity } = useAnimatedSensor(SensorType.GRAVITY, config);
  return useDerivedValue(() => ({ x: sensor.get().x - gravity.get().x, y: sensor.get().y - gravity.get().y }));
}

/** How hard the phone is being moved, in m/s² without gravity: x to the right of the screen, y to its top. All zero without a sensor. */
export const useMovement = Platform.OS === "ios" ? useAppleMovement : useAndroidMovement;
