import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma, type FakePrisma } from "../../tests/fake-prisma";

const prisma = vi.hoisted(() => ({ current: null as unknown as FakePrisma }));
vi.mock("$lib/server/db", () => ({
  get prisma() {
    return prisma.current;
  }
}));

const { createAgent, getAgent, setPreferredVoice } = await import("./agents-service");
const { Visibility, AgentType } = await import("$lib/types/db");

beforeEach(() => {
  prisma.current = createFakePrisma();
});

describe("an agent's preferred voice", () => {
  const agent = (visibility: (typeof Visibility)[keyof typeof Visibility]) =>
    createAgent({
      userId: "owner",
      name: "Ada",
      instructions: "Be Ada.",
      visibility,
      type: AgentType.Default
    });

  it("is each user's own choice for a public agent", async () => {
    const id = await agent(Visibility.Public);

    await setPreferredVoice("owner", id, "v-owner");
    await setPreferredVoice("visitor", id, "v-visitor");

    expect((await getAgent("owner", id))?.preferredVoiceId).toBe("v-owner");
    expect((await getAgent("visitor", id))?.preferredVoiceId).toBe("v-visitor");
    expect((await getAgent("someone-else", id))?.preferredVoiceId).toBeNull();

    // The visitor's link to the agent doesn't make them an owner.
    const link = await prisma.current.agentUser.findFirst({
      where: { agentId: id, userId: "visitor" }
    });
    expect(link?.isOwner).toBe(false);
  });

  it("can be cleared, and clearing nothing leaves no trace", async () => {
    const id = await agent(Visibility.Public);

    await setPreferredVoice("visitor", id, "v-visitor");
    await setPreferredVoice("visitor", id, null);
    expect((await getAgent("visitor", id))?.preferredVoiceId).toBeNull();

    await setPreferredVoice("passer-by", id, null);
    expect(
      await prisma.current.agentUser.findFirst({ where: { agentId: id, userId: "passer-by" } })
    ).toBeNull();
  });

  it("can't be set for an agent the user can't use", async () => {
    const id = await agent(Visibility.Private);
    await expect(setPreferredVoice("visitor", id, "v-visitor")).rejects.toThrow("Agent not found");
  });
});
