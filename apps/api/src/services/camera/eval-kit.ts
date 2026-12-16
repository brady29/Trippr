/** What scripts/eval-camera.ts needs: the real camera model and its checks, without the rest of the API. */
export { createGeminiCameraModel, type CameraModel, type RawTranslation } from "./model";
export { checkTranslation } from "./check";
export { createGemini } from "../gemini/client";
export { foodProfile, claimsSafe, type FoodProfile } from "@gadaboo/rules";
