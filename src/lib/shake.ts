import { Platform } from "react-native";
import { SensorType, useAnimatedSensor, useDerivedValue, type SharedValue } from "react-native-reanimated";

export type Movement = Pick<SharedValue<{ readonly x: number; readonly y: number }>, "get">;

const config = { interval: 16 };

/** Android reports the movement without gravity, and Reanimated turns its sign around. */
function useAndroidMovement(): Movement {
  const { sensor } = useAnimatedSensor(SensorType.ACCELEROMETER, config);
  return useDerivedValue(() => ({ x: -sensor.get().x, y: -sensor.get().y }));
}

/** On iOS the sensor reads gravity minus the movement. Until gravity has a reading there is nothing to take it from. */
function useAppleMovement(): Movement {
  const { sensor } = useAnimatedSensor(SensorType.ACCELEROMETER, config);
  const { sensor: gravity } = useAnimatedSensor(SensorType.GRAVITY, config);
  return useDerivedValue(() => {
    const down = gravity.get();
    const all = sensor.get();
    const ready = (down.x !== 0 || down.y !== 0 || down.z !== 0) && (all.x !== 0 || all.y !== 0 || all.z !== 0);
    return ready ? { x: down.x - all.x, y: down.y - all.y } : { x: 0, y: 0 };
  });
}

/** How hard the phone is being moved, in m/s² without gravity: x to the right of the screen, y to its top. All zero without a sensor. */
export const useMovement = Platform.OS === "ios" ? useAppleMovement : useAndroidMovement;
