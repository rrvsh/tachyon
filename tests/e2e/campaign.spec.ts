import { test, expect } from "@playwright/test";

test("new chats and campaigns never share unsent text", async ({ page }) => {
  await page.goto("/");
  const composer = page.locator("[name=message]");
  await composer.fill("ordinary draft");
  await page.locator("[data-right-tab=campaigns]").click();
  await page.locator("[data-new-campaign]").click();
  await expect(composer).toHaveValue("");
  await composer.fill("campaign draft");
  await page.locator("[data-action=new-session]").click();
  await expect(composer).toHaveValue("ordinary draft");
  await page.locator("[data-right-tab=campaigns]").click();
  await page.locator("[data-new-campaign]").click();
  await expect(composer).toHaveValue("campaign draft");
});

test("campaigns use the selected agent and resume hidden state across reload and regeneration", async ({
  page,
}) => {
  const calls: {
    messages: { role: string; content: string }[];
    model: string;
  }[] = [];
  await page.route(
    "https://openrouter.ai/api/v1/chat/completions",
    async (route) => {
      const call = route.request().postDataJSON();
      calls.push(call);
      const content =
        calls.length % 2
          ? JSON.stringify({
              minutes: 3,
              discover: { secret: "private-sentinel" },
              action: { set: {}, public: "The courier leaves." },
            })
          : `Turn ${calls.length / 2}`;
      await route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify({ choices: [{ delta: { content, reasoning: "private-sentinel" } }] })}\n\ndata: [DONE]\n\n`,
      });
    },
  );
  await page.goto("/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("settings").click();
  await page.locator("[data-setting-api-key]").fill("fake");
  await page.locator("[data-save-settings]").click();
  await button("agents").click();
  await button("create new").click();
  const form = page.locator("[data-agent-form]");
  await form.getByLabel("name").fill("Story");
  await form.getByLabel("model slug", { exact: true }).fill("test-model");
  await form.getByLabel("system prompt").fill("Use short sentences.");
  await form.getByRole("button", { name: "Save agent" }).click();
  await page
    .getByLabel("agent", { exact: true })
    .selectOption({ label: "Story" });
  await button("campaigns").click();
  await button("new campaign").click();
  await expect(page).toHaveURL(/campaign=1/);
  await expect(page.locator("[data-open-session]")).toHaveCount(0);
  const send = async (text: string) => {
    await page.locator("[name=message]").fill(text);
    await button("Send").click();
  };
  await send("Start at the gate");
  await expect(page.locator(".message.assistant")).toContainText("Turn 1");
  await expect(button("Send")).toBeVisible();
  expect(calls[0].model).toBe("test-model");
  expect(calls[1].messages[0].content).toContain("Use short sentences.");
  expect(JSON.stringify(calls[1])).not.toContain("private-sentinel");
  await button("sessions").click();
  await expect(page.locator("[data-open-session]")).toHaveCount(0);
  await page.reload();
  await page
    .getByLabel("agent", { exact: true })
    .selectOption({ label: "Default" });
  await send("Follow the courier");
  await expect(page.locator(".message.assistant").last()).toContainText(
    "Turn 2",
  );
  await expect(button("Send")).toBeVisible();
  expect(JSON.parse(calls[2].messages.at(-1)!.content).world.minute).toBe(3);
  expect(calls[2].model).not.toBe("test-model");
  expect(await page.content()).not.toContain("private-sentinel");
  await page.locator("[data-regenerate]").last().click();
  await expect(page.locator(".message.assistant").last()).toContainText(
    "Turn 3",
  );
  expect(JSON.parse(calls[4].messages.at(-1)!.content).world.minute).toBe(3);
});
