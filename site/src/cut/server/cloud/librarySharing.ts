import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getDonkeyAuthContext } from "@/lib/donkey-api-auth";
import { prisma } from "@/lib/prisma";
import { getGlobalSetting } from "@/lib/config/effective";
import {
  libraryShareTargetSchema, shareSettingsSchema,
  type LibraryShareTarget, type SharedLibraryPage,
} from "@/cut/lib/librarySharing";
import { shareAccess, shareEmailUnverified, type ShareViewer } from "@/cut/lib/shareAccess";
import { sharedFolderTrail } from "@/cut/server/cloud/sharedFolderTrail";
import { assetView, libraryCloud, templateView } from "@/cut/server/cloud/library";
import { mediaObjectUrl } from "@/cut/server/cloud/mediaCdn";
import { libraryCardKey } from "@/cut/server/cloud/r2";
import { CARD_CACHE_SECONDS, CARD_STALE_SECONDS, placeholderCard } from "@/cut/server/cloud/shareCard";
import { assetFolderScope } from "@/cut/server/cloud/assetFolders";
import { UserError, errorBody } from "@/cut/lib/userError";

const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie" };
const err = (failure: string | UserError, status: number) => Response.json(errorBody(failure, ""), { status, headers: privateHeaders });
const json = (body: unknown) => Response.json(body, { headers: privateHeaders });
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
const querySchema = z.object({
  folder: z.string().min(1).max(128).optional(),
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
});

export function createLibrarySharing(
  db: Pick<typeof prisma, "cutFolder" | "cutLibraryAsset" | "cutLibraryShare" | "cutTemplate" | "cutMediaObject">,
  getSession: (headers: Headers) => Promise<{ user: ShareViewer } | null>,
  getPageSize: () => Promise<number>,
  signMedia: typeof mediaObjectUrl = mediaObjectUrl,
  queueCard: (userId: string, assetId: string) => Promise<void> = libraryCloud.queueCard,
) {
  // A shared video's link preview is drawn in the background; the share
  // stands whether or not the still lands.
  const askCard = (userId: string, assetId: string) => {
    queueCard(userId, assetId).catch((e: unknown) => console.error("[library-share] card queue failed", e));
  };

  /** What a shared item is called and, for an asset, what kind of file it is. */
  function describe(target: LibraryShareTarget, row: NonNullable<Awaited<ReturnType<typeof ownedTarget>>>) {
    if (target.kind === "folder") {
      return { name: (row as { name: string }).name, type: null };
    }
    const view = assetView(row as Parameters<typeof assetView>[0], { fileName: "" });
    return { name: view.title || view.name, type: view.type };
  }

  async function ownedTarget(userId: string, target: LibraryShareTarget) {
    return target.kind === "folder"
      ? db.cutFolder.findFirst({ where: { id: target.id, userId, scope: assetFolderScope } })
      : db.cutLibraryAsset.findFirst({ where: { id: target.id, userId, deletedAt: null } });
  }

  const handlers = {
    async manage(req: Request, userId: string, kind: string, id: string) {
      const parsed = libraryShareTargetSchema.safeParse({ kind, id });
      if (!parsed.success) return err("Invalid share target.", 400);
      const owned = await ownedTarget(userId, parsed.data);
      if (!owned) return err("Not found.", 404);
      const where = { userId_kind_targetId: { userId, kind, targetId: id } };
      if (req.method === "DELETE") {
        await db.cutLibraryShare.deleteMany({ where: { userId, kind, targetId: id } });
        return json({ ok: true });
      }
      if (req.method === "GET") {
        const row = await db.cutLibraryShare.findUnique({ where });
        return json({ share: row ? { id: row.id, ...shareSettingsSchema.parse(row) } : null });
      }
      const body = shareSettingsSchema.safeParse(await req.json().catch(() => null));
      if (!body.success) return err("Invalid sharing settings.", 400);
      const row = await db.cutLibraryShare.upsert({
        where,
        create: { id: randomBytes(24).toString("base64url"), userId, kind, targetId: id, ...body.data },
        update: body.data,
      });
      // A shared video gets its link-preview still now, so the link unfurls
      // with its first frame by the time it is pasted.
      if (describe(parsed.data, owned).type === "video") {
        askCard(userId, id);
      }
      return json({ share: { id: row.id, ...body.data } });
    },

    async list(req: Request, token: string) {
      const resolved = await resolve(req, token);
      if (resolved instanceof Response) return resolved;
      const { share, target } = resolved;
      const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
      if (!parsed.success) return err("Invalid folder page.", 400);
      const { folder, offset } = parsed.data;
      const pageSize = await getPageSize();
      const readFolder = (id: string) => db.cutFolder.findFirst({
        where: { id, userId: share.userId, scope: assetFolderScope },
        select: { id: true, name: true, parentId: true },
      });
      const trail = target.kind === "folder"
        ? await sharedFolderTrail(target.id, folder ?? target.id, readFolder)
        : [];
      if (!trail || (target.kind === "asset" && folder)) return err("Not found.", 404);
      const folderId = trail.at(-1)?.id;
      const [folders, assets, templates] = await Promise.all([
        folderId ? db.cutFolder.findMany({
          where: { userId: share.userId, scope: assetFolderScope, parentId: folderId },
          select: { id: true, name: true }, orderBy: { id: "asc" }, skip: offset, take: pageSize + 1,
        }) : [],
        db.cutLibraryAsset.findMany({
          where: { userId: share.userId, deletedAt: null,
            ...(target.kind === "asset" ? { id: target.id } : { folderId }) },
          orderBy: { id: "asc" }, skip: offset, take: pageSize + 1,
        }),
        folderId ? db.cutTemplate.findMany({
          where: { userId: share.userId, doc: { path: ["folderId"], equals: folderId } },
          orderBy: { id: "asc" }, skip: offset, take: pageSize + 1,
        }) : [],
      ]);
      const objects = await db.cutMediaObject.findMany({
        where: { id: { in: assets.slice(0, pageSize).map((a) => a.mediaObjectId) },
          userId: share.userId, kind: "library", uploadState: "complete" },
        select: { id: true, fileName: true },
      });
      const byId = new Map(objects.map((o) => [o.id, o]));
      const publicAssets = assets.slice(0, pageSize).flatMap((a) => {
        const object = byId.get(a.mediaObjectId);
        if (!object) return [];
        const v = assetView(a, object);
        return [{ id: v.id, name: v.title || v.name, fileName: v.fileName, type: v.type, duration: v.duration,
          ...(v.width && v.height ? { width: v.width, height: v.height } : {}),
          ...(v.posterFile ? { hasPoster: true } : {}),
          ...(v.proxyFile ? { hasProxy: true } : {}),
        }];
      });
      const body: SharedLibraryPage = {
        name: trail[0]?.name ?? publicAssets[0]?.name ?? "Shared asset",
        kind: target.kind, trail, folders: folders.slice(0, pageSize).map(({ id, name }) => ({ id, name })), assets: publicAssets,
        templates: templates.slice(0, pageSize).map((row) => {
          const t = templateView(row);
          return { id: t.id, name: t.name, files: t.media.map((m) => ({ name: m.name, fileName: m.fileName })) };
        }),
        next: [folders, assets, templates].some((rows) => rows.length > pageSize) ? offset + pageSize : null,
      };
      return json(body);
    },

    /** What the share page's document says about the link. Only a public
     * share names its item; a restricted one stays a neutral invite. The
     * version changes once a video's still lands, so a crawler that saw the
     * drawn card asks again. */
    async meta(token: string) {
      if (!tokenSchema.safeParse(token).success) return null;
      const share = await db.cutLibraryShare.findUnique({ where: { id: token } });
      const target = libraryShareTargetSchema.safeParse({ kind: share?.kind, id: share?.targetId });
      if (!share || !target.success) return null;
      if (share.access !== "public") return { isPublic: false as const };
      const owned = await ownedTarget(share.userId, target.data);
      if (!owned) return null;
      const { name, type } = describe(target.data, owned);
      const card = type === "video"
        ? await db.cutMediaObject.findFirst({
          where: { userId: share.userId, r2Key: libraryCardKey(share.userId, target.data.id), uploadState: "complete" },
          select: { updatedAt: true },
        })
        : null;
      return { isPublic: true as const, name, type, version: card ? card.updatedAt.getTime() : 0 };
    },

    /** The image a link to this share unfurls with: a video's first frame, an
     * image itself, or the drawn card with the item's name until a still
     * exists. A public share's answer is cacheable by anyone; a restricted
     * one depends on the viewer's session. */
    async card(req: Request, token: string) {
      const resolved = await resolve(req, token);
      if (resolved instanceof Response) return resolved;
      const { share, target, owned } = resolved;
      const cacheable = share.access === "public";
      const headers = cacheable
        ? { "Cache-Control": `public, s-maxage=${CARD_CACHE_SECONDS}, stale-while-revalidate=${CARD_STALE_SECONDS}` }
        : privateHeaders;
      const { name, type } = describe(target, owned);
      const redirectTo = (key: string, version: Date) => new Response(null, {
        status: 302,
        headers: { ...headers, Location: signMedia(key, {
          version: String(version.getTime()),
          minLifetimeSeconds: CARD_CACHE_SECONDS + CARD_STALE_SECONDS,
        }) },
      });

      // A video unfurls with its stored first frame, an image with itself.
      if (type === "video" || type === "image") {
        const object = await db.cutMediaObject.findFirst({
          where: type === "video"
            ? { userId: share.userId, r2Key: libraryCardKey(share.userId, target.id), uploadState: "complete" }
            : { userId: share.userId, id: (owned as { mediaObjectId: string }).mediaObjectId, uploadState: "complete" },
        });
        if (object) {
          return redirectTo(object.r2Key, object.updatedAt);
        }
        if (type === "video") {
          askCard(share.userId, target.id);
        }
      }

      // No still yet: the drawn card, on a short leash so the real one takes over.
      const short = cacheable ? "public, s-maxage=60, stale-while-revalidate=600" : "private, no-store";
      return new Response(placeholderCard(name).body, {
        status: 200,
        headers: { "Content-Type": "image/png", "Cache-Control": short },
      });
    },

    async media(req: Request, token: string, assetId: string) {
      const resolved = await resolve(req, token);
      if (resolved instanceof Response) return resolved;
      const { share, target } = resolved;
      if (!z.string().min(1).max(128).safeParse(assetId).success) return err("Not found.", 404);
      const query = z.object({
        poster: z.enum(["1"]).optional(),
        proxy: z.enum(["1"]).optional(),
        resolve: z.enum(["1"]).optional(),
      }).safeParse(Object.fromEntries(new URL(req.url).searchParams));
      if (!query.success) return err("Invalid media request.", 400);
      let fileName: string;
      let mediaObjectId: string | undefined;
      // The playable copy is an object of kind "proxy" beside the library's files.
      let proxyFile: string | undefined;
      if (target.kind === "asset" && target.id !== assetId) return err("Not found.", 404);
      const row = await db.cutLibraryAsset.findFirst({
        where: { id: assetId, userId: share.userId, deletedAt: null },
      });
      if (!row) return err("Not found.", 404);
      const folderId = row.folderId;
      if (query.data.poster) {
        const posterFile = assetView(row, { fileName: "" }).posterFile;
        if (!posterFile) return err("Not found.", 404);
        fileName = posterFile;
      } else if (query.data.proxy) {
        proxyFile = assetView(row, { fileName: "" }).proxyFile;
        if (!proxyFile) return err("Not found.", 404);
        fileName = proxyFile;
      } else {
        mediaObjectId = row.mediaObjectId;
        fileName = "";
      }
      if (target.kind === "folder") {
        if (!folderId || !(await sharedFolderTrail(target.id, folderId, (id) =>
          db.cutFolder.findFirst({ where: { id, userId: share.userId, scope: assetFolderScope },
            select: { id: true, name: true, parentId: true } })))) return err("Not found.", 404);
      }
      const object = await db.cutMediaObject.findFirst({
        where: { userId: share.userId, kind: proxyFile ? "proxy" : "library", uploadState: "complete",
          ...(proxyFile ? { projectId: null } : {}),
          ...(mediaObjectId ? { id: mediaObjectId } : { fileName }) },
      });
      if (!object) return err("Not found.", 404);
      const url = signMedia(object.r2Key, { version: String(object.updatedAt.getTime()) });
      if (query.data.resolve) return json({ url });
      return new Response(null, { status: 302, headers: { ...privateHeaders, Location: url } });
    },
  };

  async function resolve(req: Request, token: string) {
    if (!tokenSchema.safeParse(token).success) return err("Not found.", 404);
    const share = await db.cutLibraryShare.findUnique({ where: { id: token } });
    if (!share) return err("Not found.", 404);
    const settings = shareSettingsSchema.safeParse(share);
    const target = libraryShareTargetSchema.safeParse({ kind: share.kind, id: share.targetId });
    if (!settings.success || !target.success) return err("Not found.", 404);
    const session = share.access === "public" ? null : await getSession(req.headers);
    const access = shareAccess({ ...settings.data, userId: share.userId }, session?.user ?? null);
    if (access === "signed-out") {
      return err(new UserError("share_sign_in", "Sign in to view this share."), 401);
    }
    if (access === "unverified") {
      return err(shareEmailUnverified(), 403);
    }
    if (access === "not-invited") {
      return err(new UserError("share_no_access", "You don't have access to this share."), 403);
    }
    const owned = await ownedTarget(share.userId, target.data);
    if (!owned) return err("Not found.", 404);
    return { share, target: target.data, owned };
  }

  return handlers;
}

export const librarySharing = createLibrarySharing(
  prisma,
  async (headers) => {
    const context = await getDonkeyAuthContext(headers, { allowRunner: true, allowApiKey: true });
    if (!context) return null;
    const user = await prisma.user.findUnique({ where: { id: context.userId }, select: { id: true, email: true, emailVerified: true } });
    return user ? { user } : null;
  },
  async () => (await getGlobalSetting("librarySharing")).pageSize,
);
