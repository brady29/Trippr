/** What scripts/eval-camera.ts needs: the real camera model and its checks, without the rest of the API. */
import { createModel, type Purpose } from "../../ai";
import { createGeminiAdapter, type Gemini } from "../../ai/gemini";
import { createModelCameraModel, type CameraModel } from "./model";

export { createModelCameraModel, type CameraModel, type RawTranslation } from "./model";
export { checkTranslation } from "./check";
export { createGemini } from "../../ai/gemini";
export { foodProfile, claimsSafe, type FoodProfile } from "@gadaboo/rules";

/** The camera on Gemini through the Model, every purpose on `modelName`. */
export function createGeminiCameraModel(gemini: Gemini, options: { model: string }): CameraModel {
  const purposes: Purpose[] = ["assistant", "planner", "inbox", "lookup", "seed", "camera", "guide", "taste"];
  const models = Object.fromEntries(purposes.map((p) => [p, options.model])) as Record<Purpose, string>;
  return createModelCameraModel(createModel(createGeminiAdapter(gemini, { models })));
}
