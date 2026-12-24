import { describe, expect, spyOn, test } from "bun:test";
import { openReference } from "./projectReference";
import { SHARE_EMAIL_UNVERIFIED } from "./shareAccess";

// The chat opens share links too, and tells the person what stands in the way.
describe("a restricted share link", () => {
  const link = { kind: "share", token: "tok" } as const;
  const refuse = (code: string) =>
    spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ error: "Refused.", code }, { status: 403 }));

  test("tells an uninvited account from one whose address is unproven", async () => {
    const denied = refuse("share_access_denied");
    try {
      await expect(openReference(link)).rejects.toThrow("not invited");
    } finally { denied.mockRestore(); }
    const unproven = refuse(SHARE_EMAIL_UNVERIFIED);
    try {
      await expect(openReference(link)).rejects.toThrow("connect Google");
    } finally { unproven.mockRestore(); }
  });
});
