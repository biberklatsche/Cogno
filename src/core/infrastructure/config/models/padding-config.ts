import { z } from "zod";

const PaddingValueSchema = z.number().min(0);

export const PaddingSchema = z.strictObject({
  left: PaddingValueSchema.optional().describe(
    "Space between the terminal text and the left edge, in multiples of the app font size.",
  ),
  right: PaddingValueSchema.optional().describe(
    "Space between the terminal text and the right edge, in multiples of the app font size.",
  ),
  top: PaddingValueSchema.optional().describe(
    "Space between the terminal text and the top edge, in multiples of the app font size.",
  ),
  bottom: PaddingValueSchema.optional().describe(
    "Space between the terminal text and the bottom edge, in multiples of the app font size.",
  ),
  remove_on_full_screen_app: z
    .boolean()
    .optional()
    .describe("Remove the padding while a full-screen program such as vim or less is open."),
});
