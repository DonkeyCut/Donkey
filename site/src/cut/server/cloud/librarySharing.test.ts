import { describe, expect, mock, test } from "bun:test";
import { prisma } from "@/lib/prisma";
import { SHARE_EMAIL_UNVERIFIED, shareAccess } from "@/cut/lib/shareAccess";
import { sharedFolderTrail } from "@/cut/server/cloud/sharedFolderTrail";
import { createLibrarySharing } from "@/cut/server/cloud/librarySharing";
import { shareSettingsSchema } from "@/cut/lib/librarySharing";

const token = "abcdefghijklmnopqrstuvwx12345678";
const now = new Date("2026-01-01");
const share = { id: token, userId: "owner", kind: "folder", targetId: "root", access: "public", emails: [], createdAt: now, updatedAt: now };
const folder = (id: string, parentId: string | null = null) => ({ id, name: id, parentId, userId: "owner", scope: "library", createdAt: now, updatedAt: now });
const asset = { id: "asset", userId: "owner", folderId: "child", mediaObjectId: "object", meta: { name: "Sound.mp3", type: "audio" }, deletedAt: null, createdAt: now, updatedAt: now };
const request = (method = "GET", body?: unknown) => new Request(`https://donkeycut.com/api/cut-shared/library/${token}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
function harness() {
  const rows = [folder("root"), folder("child", "root"), folder("sibling")];
  const db = {
    cutLibraryShare: {
      findUnique: mock(async () => share as typeof share | null),
      upsert: mock(async (args: unknown) => { void args; return share; }),
      deleteMany: mock(async (args: unknown) => { void args; return { count: 1 }; }),
    },
    cutFolder: {
      findFirst: mock(async (args: { where: { id: string; userId: string; scope: { in: string[] } } }) =>
        rows.find((row) => row.id === args.where.id && row.userId === args.where.userId && args.where.scope.in.includes(row.scope)) ?? null),
      findMany: mock(async (args: unknown) => { void args; return [folder("child", "root")]; }),
    },
    cutLibraryAsset: {
      findFirst: mock(async (args: unknown) => { void args; return asset as typeof asset | null; }),
      findMany: mock(async (args: unknown) => { void args; return [asset]; }),
    },
    cutTemplate: { findMany: mock(async () => []), findFirst: mock(async () => null) },
    cutMediaObject: {
      findFirst: mock(async (args: unknown) => { void args; return ({ id: "object", fileName: "sound.mp3", r2Key: "cut/owner/library/sound.mp3", updatedAt: now }); }),
      findMany: mock(async () => [{ id: "object", fileName: "sound.mp3" }]),
    },
  };
  const session = mock(async () => null);
  const sign = mock((key: string, opts?: { version?: string; minLifetimeSeconds?: number }) => {
    void opts;
    return `https://media.test/${key}`;
  });
  const queueCard = mock(async (userId: string, assetId: string) => { void userId; void assetId; });
  const api = createLibrarySharing(db as unknown as typeof prisma, session, async () => 2, sign, queueCard);
  return { api, db, session, sign, queueCard };
}

describe("library sharing", () => {
  test("access requires public sharing, ownership, or a verified invited email", () => {
    const settings = { userId: "owner", access: "restricted" as const, emails: ["friend@example.com"] };
    expect(shareAccess(settings, null)).toBe("signed-out");
    expect(shareAccess({ ...settings, access: "public" }, null)).toBe("allowed");
    expect(shareAccess(settings, { id: "owner", email: "owner@example.com", emailVerified: false })).toBe("allowed");
    expect(shareAccess(settings, { id: "friend", email: "FRIEND@example.com", emailVerified: true })).toBe("allowed");
    expect(shareAccess(settings, { id: "friend", email: "friend@example.com", emailVerified: false })).toBe("unverified");
    expect(shareAccess(settings, { id: "stranger", email: "stranger@example.com", emailVerified: true })).toBe("not-invited");
    expect(shareSettingsSchema.parse({ access: "restricted", emails: [" Friend@example.com ", "friend@example.com"] }).emails).toEqual(["friend@example.com"]);
    expect(shareSettingsSchema.safeParse({ access: "public", emails: ["bad"] }).success).toBe(false);
    expect(shareSettingsSchema.safeParse({ access: "typo", emails: [] }).success).toBe(false);
  });
  test("an invited account with an unproven address is asked to prove it", async () => {
    const { api, db, session } = harness();
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, access: "restricted", emails: ["friend@example.com"] as never[] });
    session.mockResolvedValue({ user: { id: "friend", email: "friend@example.com", emailVerified: false } } as never);
    const refused = await api.media(request(), token, "asset");
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe(SHARE_EMAIL_UNVERIFIED);
    session.mockResolvedValue({ user: { id: "friend", email: "friend@example.com", emailVerified: true } } as never);
    expect((await api.media(request(), token, "asset")).status).toBe(302);
  });
  test("ancestry accepts descendants and rejects siblings, missing parents, and cycles", async () => {
    const rows = [folder("root"), folder("child", "root"), folder("grandchild", "child"), folder("sibling"), folder("cycle", "cycle")];
    const read = async (id: string) => rows.find((row) => row.id === id) ?? null;
    expect(await sharedFolderTrail("root", "grandchild", read)).toEqual([{ id: "root", name: "root" }, { id: "child", name: "child" }, { id: "grandchild", name: "grandchild" }]);
    for (const id of ["sibling", "missing", "cycle"]) expect(await sharedFolderTrail("root", id, read)).toBeNull();
  });
  test("revoked and malformed links cannot read media", async () => {
    const { api, db } = harness();
    const lookup = db.cutLibraryShare.findUnique.mockResolvedValue(null);
    expect((await api.media(request(), "bad", "asset")).status).toBe(404);
    expect(lookup).not.toHaveBeenCalled();
    expect((await api.media(request(), token, "asset")).status).toBe(404);
  });
  test("authenticated clients resolve a media URL after the same grant checks", async () => {
    const { api, db } = harness();
    const req = new Request(`https://donkeycut.com/api/cut-shared/library/${token}/media/asset?resolve=1`);
    const response = await api.media(req, token, "asset");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://media.test/cut/owner/library/sound.mp3" });
    expect(response.headers.get("Location")).toBeNull();
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, access: "restricted" });
    expect((await api.media(req, token, "asset")).status).toBe(401);
  });
  test("restricted reads stop before content lookup without a session", async () => {
    const { api, db } = harness();
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, access: "restricted" });
    const contents = db.cutLibraryAsset.findFirst;
    const response = await api.media(request(), token, "asset");
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(contents).not.toHaveBeenCalled();
  });
  test("an asset moved outside the tree loses folder-link access", async () => {
    const { api, db } = harness();
    db.cutLibraryAsset.findFirst.mockResolvedValue({ ...asset, folderId: "sibling" });
    const media = db.cutMediaObject.findFirst;
    expect((await api.media(request(), token, "asset")).status).toBe(404);
    expect(media).not.toHaveBeenCalled();
  });
  test("a standalone link cannot access another asset", async () => {
    const { api, db } = harness();
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, kind: "asset", targetId: "asset" });
    expect((await api.media(request(), token, "other-asset")).status).toBe(404);
  });
  test("share changes require target ownership and validate settings", async () => {
    const { api, db } = harness();
    const write = db.cutLibraryShare.upsert;
    expect((await api.manage(request("PUT", { access: "public", emails: [] }), "stranger", "folder", "root")).status).toBe(404);
    expect((await api.manage(request("PUT", { access: "bad", emails: [] }), "owner", "folder", "root")).status).toBe(400);
    expect(write).not.toHaveBeenCalled();
    expect((await api.manage(request("PUT", { access: "restricted", emails: ["Friend@example.com"] }), "owner", "folder", "root")).status).toBe(200);
    const args = write.mock.calls[0][0] as Parameters<typeof prisma.cutLibraryShare.upsert>[0];
    expect(args.where).toEqual({ userId_kind_targetId: { userId: "owner", kind: "folder", targetId: "root" } });
    expect(/^[A-Za-z0-9_-]{32}$/.test(args.create.id)).toBe(true);
    expect(args.update.emails).toEqual(["friend@example.com"]);
    const remove = db.cutLibraryShare.deleteMany;
    expect((await api.manage(request("DELETE"), "owner", "folder", "root")).status).toBe(200);
    expect(remove.mock.calls[0][0]).toEqual({ where: { userId: "owner", kind: "folder", targetId: "root" } });
  });
  test("sharing a video queues its link-preview still; other files queue nothing", async () => {
    const { api, db, queueCard } = harness();
    expect((await api.manage(request("PUT", { access: "public", emails: [] }), "owner", "asset", "asset")).status).toBe(200);
    expect(queueCard).not.toHaveBeenCalled();
    db.cutLibraryAsset.findFirst.mockResolvedValue({ ...asset, meta: { name: "Beach.mov", type: "video" } });
    expect((await api.manage(request("PUT", { access: "public", emails: [] }), "owner", "asset", "asset")).status).toBe(200);
    expect(queueCard.mock.calls).toEqual([["owner", "asset"]]);
  });

  test("a shared video unfurls with its stored first frame, or its drawn name until one lands", async () => {
    const { api, db, sign, queueCard } = harness();
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, kind: "asset", targetId: "asset" });
    db.cutLibraryAsset.findFirst.mockResolvedValue({ ...asset, meta: { name: "Beach.mov", type: "video" } });
    const stored = await api.card(request(), token);
    expect(stored.status).toBe(302);
    expect(stored.headers.get("Cache-Control")?.startsWith("public")).toBe(true);
    expect(sign.mock.calls[0][0]).toBe("cut/owner/library/sound.mp3");
    expect(db.cutMediaObject.findFirst.mock.calls[0][0]).toEqual({
      where: { userId: "owner", r2Key: "cut/owner/library-cards/asset.jpg", uploadState: "complete" },
    });
    db.cutMediaObject.findFirst.mockResolvedValue(null as never);
    const drawn = await api.card(request(), token);
    expect(drawn.status).toBe(200);
    expect(drawn.headers.get("Content-Type")).toBe("image/png");
    expect(queueCard.mock.calls).toEqual([["owner", "asset"]]);
  });

  test("page metadata names only a public share's item", async () => {
    const { api, db } = harness();
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, kind: "asset", targetId: "asset", access: "restricted" });
    expect(await api.meta(token)).toEqual({ isPublic: false });
    db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, kind: "asset", targetId: "asset" });
    db.cutLibraryAsset.findFirst.mockResolvedValue({ ...asset, meta: { name: "Beach.mov", title: "Beach", type: "video" } as typeof asset.meta });
    expect(await api.meta(token)).toEqual({ isPublic: true, name: "Beach", type: "video", version: now.getTime() });
  });

  test("folder listings expose only their scoped page and omit owner metadata", async () => {
    const { api, db } = harness();
    const response = await api.list(request(), token);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.name).toBe("root");
    expect(body.assets).toEqual([{ id: "asset", name: "Sound.mp3", fileName: "sound.mp3", type: "audio", duration: 0 }]);
    expect(db.cutLibraryAsset.findMany.mock.calls[0][0]).toMatchObject({ where: { userId: "owner", deletedAt: null, folderId: "root" }, take: 3 });
    expect(JSON.stringify(body)).not.toContain("owner");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });
  test("deleted targets and sibling folder requests do not produce a listing", async () => {
    const { api, db } = harness();
    expect((await api.list(new Request(`${request().url}?folder=sibling`), token)).status).toBe(404);
    db.cutFolder.findFirst.mockResolvedValue(null);
    expect((await api.list(request(), token)).status).toBe(404);
    expect(db.cutLibraryAsset.findMany).not.toHaveBeenCalled();
  });

  test("authorized media resolves the owner's complete object as a view-only link", async () => {
    const { api, db, sign } = harness();
    const response = await api.media(new Request(`${request().url}?download=1`), token, "asset");
    expect(response.status).toBe(302);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(sign.mock.calls[0]).toEqual(["cut/owner/library/sound.mp3", { version: String(now.getTime()) }]);
    expect(db.cutMediaObject.findFirst.mock.calls[0][0]).toEqual({ where: { userId: "owner", kind: "library", uploadState: "complete", id: "object" } });
    db.cutLibraryAsset.findFirst.mockResolvedValue(null);
    expect((await api.media(request(), token, "asset")).status).toBe(404);
  });

  test("shared cards receive dimensions and poster availability without private metadata", async () => {
    const { api, db } = harness();
    const meta = { ...asset.meta, width: 1920, height: 1080, posterFile: "private-cover.jpg", source: { url: "https://private.test" } };
    db.cutLibraryAsset.findMany.mockResolvedValue([{ ...asset, meta }]);
    const body = await (await api.list(request(), token)).json();
    expect(body.assets[0]).toMatchObject({ width: 1920, height: 1080, hasPoster: true });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  test("poster requests resolve only the asset's stored poster in the owner's library", async () => {
    const { api, db, sign } = harness();
    const meta = { ...asset.meta, posterFile: "cover.jpg" };
    db.cutLibraryAsset.findFirst.mockResolvedValue({ ...asset, meta });
    db.cutMediaObject.findFirst.mockResolvedValue({ id: "poster", fileName: "cover.jpg", r2Key: "cut/owner/library/cover.jpg", updatedAt: now });
    const response = await api.media(new Request(`${request().url}?poster=1&file=unrelated.jpg`), token, "asset");
    expect(response.status).toBe(302);
    expect(db.cutMediaObject.findFirst.mock.calls[0][0]).toEqual({ where: { userId: "owner", kind: "library", uploadState: "complete", fileName: "cover.jpg" } });
    expect(sign.mock.calls[0]).toEqual(["cut/owner/library/cover.jpg", { version: String(now.getTime()) }]);
  });

  test("posters keep share access and folder boundaries", async () => {
    const req = new Request(`${request().url}?poster=1`);
    for (const scenario of ["missing", "moved", "restricted", "revoked"] as const) {
      const { api, db, sign } = harness();
      const meta = { ...asset.meta, posterFile: "cover.jpg" };
      if (scenario === "moved") db.cutLibraryAsset.findFirst.mockResolvedValue({ ...asset, meta, folderId: "sibling" });
      if (scenario === "restricted") db.cutLibraryShare.findUnique.mockResolvedValue({ ...share, access: "restricted" });
      if (scenario === "revoked") db.cutLibraryShare.findUnique.mockResolvedValue(null);
      expect((await api.media(req, token, "asset")).status).toBe(scenario === "restricted" ? 401 : 404);
      expect(sign).not.toHaveBeenCalled();
      expect(db.cutMediaObject.findFirst).not.toHaveBeenCalled();
    }
  });

});
