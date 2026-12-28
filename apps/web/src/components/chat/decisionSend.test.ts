import { expect, it } from "vite-plus/test";

import { toggleDecisionChoice, useDecisionSendStore } from "./decisionSend";

it("toggles an answer", () => {
  toggleDecisionChoice("message", 0, 1);
  toggleDecisionChoice("message", 1, "declined");
  toggleDecisionChoice("message", 0, 1);
  expect(useDecisionSendStore.getState().choicesByMessageId.message).toEqual({ 1: "declined" });
});
