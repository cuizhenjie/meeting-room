import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

async function checkLayout(page, width, filename) {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 960 });
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.equal(pageWidth, width, filename + " page overflows");
  if (process.env.GUEST_QA_DIR) {
    await mkdir(process.env.GUEST_QA_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.GUEST_QA_DIR, filename + ".png") });
  }
}

export async function runGuestUI({ session, origin }) {
  const guest = await session(null, "/auth/login", true);
  let manager;
  try {
    const guestLink = guest.getByRole("link", { name: /访客预约/ });
    await guestLink.waitFor();
    await checkLayout(guest, 390, "mobile-login");
    await guestLink.click();
    await guest.locator(".slot-cell").first().waitFor();
    for (const width of [320, 768, 1440]) {
      await checkLayout(guest, width, "guest-booking-" + width);
      const nav = guest.getByRole("navigation", { name: "主导航" });
      assert.equal(await nav.getByRole("link").count(), 2);
      assert.equal(await nav.getByRole("link", { name: "我的预约" }).isVisible(), true);
    }
    await guest.setViewportSize({ width: 390, height: 844 });
    const date = new Date(Date.now() + (16 * 24 + 8) * 3600000).toISOString().slice(0, 10);
    await guest.getByLabel("查看日期", { exact: true }).fill(date);
    await guest.locator('.slot-cell[data-room="a-201"][data-date="' + date + '"][data-state="free"]').first().click();
    await guest.getByRole("button", { name: "填写预约" }).click();
    const form = guest.getByRole("dialog");
    const name = form.getByRole("textbox", { name: "预约人姓名（必填）" });
    const contact = form.getByRole("textbox", { name: "预约人联系方式（必填）" });
    assert.equal(await name.inputValue(), "");
    assert.equal(await name.evaluate((el) => el.validity.valueMissing), true);
    assert.equal(await contact.evaluate((el) => el.validity.valueMissing), true);
    assert.equal(await form.locator('input[type="file"]').count(), 0);
    const purpose = "访客预约界面回归";
    await form.locator('[name="purpose"]').fill(purpose);
    await form.locator('[name="people"]').fill("2");
    await form.locator('[name="needs"]').fill("白板");
    await name.fill("试点访客");
    await contact.fill("分机 001");
    await checkLayout(guest, 390, "guest-form-390");
    await form.getByRole("button", { name: "提交预约", exact: true }).click();
    const detail = guest.getByRole("dialog");
    await detail.getByRole("heading", { name: purpose }).waitFor();
    await detail.getByText("待审批", { exact: true }).waitFor();
    await detail.getByRole("button", { name: "关闭" }).click();
    assert.equal(new URL(guest.url()).hash, "#mine");

    manager = await session("replace_manager_a");
    await manager.getByRole("link", { name: "负责人审批", exact: true }).click();
    await manager.getByRole("button", { name: new RegExp(purpose) }).click();
    const decision = manager.getByRole("dialog");
    await decision.getByText("分机 001", { exact: true }).waitFor();
    await decision.getByRole("button", { name: "通过预约", exact: true }).click();
    await decision.getByRole("button", { name: "确认通过", exact: true }).click();
    await decision.waitFor({ state: "hidden" });

    await guest.getByRole("button", { name: "刷新", exact: true }).click();
    await guest.getByRole("button", { name: new RegExp(purpose + ".*已通过") }).click();
    await detail.getByText("已通过", { exact: true }).waitFor();
    await checkLayout(guest, 390, "guest-approved-390");
    await detail.getByRole("button", { name: "关闭" }).click();
    guest.once("dialog", (d) => d.accept());
    await guest.getByRole("button", { name: "退出访客模式" }).click();
    await guest.waitForURL(origin + "/auth/login");
    await guestLink.click();
    await guest.getByRole("link", { name: "我的预约" }).click();
    await guest.getByText("暂无进行中的预约", { exact: true }).waitFor();
    console.log("PASS guest UI: required contact fields, submission, manager approval, browser-local status, guest logout and 320/768/1440px layouts");
  } finally {
    await guest.context().close();
    if (manager) await manager.context().close();
  }
}
