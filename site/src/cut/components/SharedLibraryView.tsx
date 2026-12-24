"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Folder, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useSharedLibrary } from "@/queries/sharing";
import { ApiError } from "@/queries/apiClient";
import { librarySharePath, type SharedLibraryAsset } from "@/cut/lib/librarySharing";
import { authHrefFor } from "@/app/_components/landing/useAppEntryHref";
import { LibraryCard, LIBRARY_TILE_AREA, LIBRARY_AUDIO_TILE_AREA } from "@/cut/components/LibraryCard";
import { Lightbox, MediaViewer } from "@/cut/components/Lightbox";
import { ConfirmShareEmail } from "@/cut/components/share/ConfirmShareEmail";
import { useCutBase } from "@/cut/lib/nav";
import { SHARE_EMAIL_UNVERIFIED } from "@/cut/lib/shareAccess";

/** Where a shared asset's file, poster, and playable copy live. */
function sharedMediaOf(asset: SharedLibraryAsset, token: string) {
  const src = `/api/cut-shared/library/${encodeURIComponent(token)}/media/${encodeURIComponent(asset.id)}`;
  const poster = asset.hasPoster ? `${src}?poster=1` : undefined;
  // A master the browser cannot decode plays from its copy.
  const play = asset.hasProxy ? `${src}?proxy=1` : undefined;
  return { src, play, poster };
}

function Asset({ asset, token }: { asset: SharedLibraryAsset; token: string }) {
  return <LibraryCard
    asset={{ ...asset, addedAt: 0, residency: "cloud" }}
    area={asset.type === "video" || asset.type === "image" ? LIBRARY_TILE_AREA : LIBRARY_AUDIO_TILE_AREA}
    sharedMedia={sharedMediaOf(asset, token)}
  />;
}

/** A link to one asset opens on it: the player centered on the page, its name
 * under it. */
function SharedAssetPage({ asset, token }: { asset: SharedLibraryAsset; token: string }) {
  const media = sharedMediaOf(asset, token);
  // The viewer fills the page below the header: a size container growing into
  // the rest of the column, so the media sizes to it and follows resizes.
  return <div className="flex min-h-0 flex-1 justify-center [container-type:size]">
    <MediaViewer item={{
      kind: asset.type, src: media.play ?? media.src, name: asset.name, prompt: "", assetId: null, bare: true,
      duration: asset.duration, poster: media.poster,
      ...(asset.width && asset.height ? { ratio: asset.width / asset.height } : {}),
    }}>
      <h1 className="min-w-0 text-lg font-semibold break-words">{asset.name}</h1>
    </MediaViewer>
  </div>;
}

export function SharedLibraryView() {
  const t = useTranslations("home.sharedLibrary");
  const { token } = useParams<{ token: string }>();
  const params = useSearchParams();
  const folder = params.get("folder");
  const offsetValue = Number(params.get("offset") ?? "0");
  const offset = Number.isSafeInteger(offsetValue) && offsetValue >= 0 ? offsetValue : 0;
  const query = useSharedLibrary(token, folder, offset);
  const base = useCutBase();
  const path = `${base.replace(/\/app$/, "")}${librarySharePath(token)}`;
  const href = (id?: string | null, page = 0) => {
    const p = new URLSearchParams();
    if (id) p.set("folder", id);
    if (page) p.set("offset", String(page));
    return `${path}${p.size ? `?${p}` : ""}`;
  };
  const data = query.data;
  const status = query.error instanceof ApiError ? query.error.status : 0;
  const unverified = query.error instanceof ApiError && query.error.code === SHARE_EMAIL_UNVERIFIED;
  return <main className="app-surface min-h-dvh min-w-0 bg-background font-system text-foreground">
    {/* A single shared asset takes the whole window, at a fixed height: the
        viewer's size container only reports a height its column pins down,
        and a column that merely grows to fill the window reports none. A
        folder scrolls at the reading width its grid is laid out for. */}
    <div className={cn("mx-auto flex flex-col px-5 py-9 sm:px-10", data?.kind === "asset" ? "h-dvh" : "min-h-dvh max-w-6xl")}>
      <header className="mb-8 flex items-center justify-between gap-4">
        <Link href={base} className="text-lg font-semibold">Donkey Cut</Link>
        <span className="text-xs text-muted-foreground">{data?.kind === "asset" ? t("viewOnlyAsset") : t("viewOnly")}</span>
      </header>
      {query.isPending ? <div role="status" className="grid min-h-64 place-items-center"><Loader2 aria-label={t("loading")} className="size-5 animate-spin" /></div>
        : unverified ? <div className="flex min-h-64 flex-col items-center justify-center gap-4">
          <ConfirmShareEmail />
          {/* The invite may name another address, which only another account opens. */}
          <Link href={authHrefFor("/sign-in", href(folder, offset))} className={buttonVariants({ variant: "outline" })}>{t("signIn")}</Link>
        </div>
        : query.isError ? <div className="flex min-h-64 flex-col items-center justify-center gap-4 text-center">
          <p role="alert" className="text-sm text-muted-foreground">{status === 401 ? t("signInToView") : status === 403 ? t("noAccess") : status === 404 ? t("gone") : t("loadFailed")}</p>
          {status === 401 || status === 403
            ? <Link href={authHrefFor("/sign-in", href(folder, offset))} className={buttonVariants()}>{t("signIn")}</Link>
            : status !== 404 && <button onClick={() => void query.refetch()} className={buttonVariants({ variant: "outline" })}>{t("tryAgain")}</button>}
        </div> : data?.kind === "asset" && data.assets[0] ? <SharedAssetPage asset={data.assets[0]} token={token} />
        : data && <>
          <nav aria-label={t("breadcrumb")} className="mb-5 flex flex-wrap items-center gap-2 text-lg font-semibold">
            {data.trail.length ? data.trail.map((f, i) => <span key={f.id} className="flex items-center gap-2">
              {i > 0 && <span className="text-muted-foreground">/</span>}
              {i === data.trail.length - 1 ? <span>{f.name}</span> : <Link href={href(f.id)} className="text-muted-foreground hover:text-foreground">{f.name}</Link>}
            </span>) : <h1>{data.name}</h1>}
          </nav>
          {!!data.folders.length && <div className="mb-7 flex flex-wrap gap-2">
            {data.folders.map((f) => <Link key={f.id} href={href(f.id)} className="flex w-24 flex-col gap-1 rounded-xl p-2 hover:bg-muted">
              <Folder className="size-10 fill-[#8cc5ff] text-[#8cc5ff]" /><span className="line-clamp-2 text-xs font-medium">{f.name}</span>
            </Link>)}
          </div>}
          <div className="flex flex-wrap items-start gap-4">
            {data.assets.map((asset) => <Asset key={asset.id} asset={asset} token={token} />)}
          </div>
          {data.templates.map((tpl) => <section key={tpl.id} className="mt-5 rounded-xl border p-4">
            <h2 className="mb-2 text-sm font-medium">{tpl.name}</h2>
            <p className="mb-2 text-xs text-muted-foreground">{t("templateMedia")}</p>
            {tpl.files.map((f, i) => <p key={i} className="py-1 text-sm">{f.name}</p>)}
          </section>)}
          {!data.folders.length && !data.assets.length && !data.templates.length && <p className="py-16 text-center text-sm text-muted-foreground">{t("emptyFolder")}</p>}
          <nav aria-label={t("pages")} className="mt-6 flex justify-between">
            {offset > 0 ? <Link href={href(folder)} className={buttonVariants({ variant: "outline" })}>{t("firstPage")}</Link> : <span />}
            {data.next !== null && <Link href={href(folder, data.next)} className={buttonVariants({ variant: "outline" })}>{t("nextPage")}</Link>}
          </nav>
        </>}
    </div>
    <Lightbox />
  </main>;
}
