import { describe, expect, it } from "vitest";
import { resolveVoiceId } from "./voice";

describe("resolveVoiceId", () => {
  const voices = [{ voice_id: "v-rachel" }, { voice_id: "v-adam" }];

  it("uses the agent's preferred voice when the user has it", () => {
    expect(resolveVoiceId("v-adam", voices, "v-rachel")).toBe("v-adam");
  });

  it("falls back to the selected voice without a preference", () => {
    expect(resolveVoiceId(null, voices, "v-rachel")).toBe("v-rachel");
    expect(resolveVoiceId(undefined, voices, "v-rachel")).toBe("v-rachel");
  });

  it("falls back when the preferred voice isn't one of the user's voices", () => {
    expect(resolveVoiceId("v-someone-elses", voices, "v-rachel")).toBe("v-rachel");
    expect(resolveVoiceId("v-adam", null, "v-rachel")).toBe("v-rachel");
    expect(resolveVoiceId("v-adam", undefined, undefined)).toBeUndefined();
  });
});
