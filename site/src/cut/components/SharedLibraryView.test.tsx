import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PathParamsContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { SHARE_EMAIL_UNVERIFIED } from "@/cut/lib/shareAccess";
import { WithIntl } from "@/i18n/testing";
import { ApiError } from "@/queries/apiClient";
import { SharedLibraryView } from "./SharedLibraryView";

/** The page as it reads once the server has refused the share with `code`. */
function refusedPage(code: string): string {
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  const query = client.getQueryCache().build(client, { queryKey: ["shared-library", "tok", null, 0] });
  query.setState({ status: "error", error: new ApiError("Refused.", 403, code, []) });

  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PathParamsContext.Provider value={{ token: "tok" }}>
        <SearchParamsContext.Provider value={new URLSearchParams()}>
          <WithIntl><SharedLibraryView /></WithIntl>
        </SearchParamsContext.Provider>
      </PathParamsContext.Provider>
    </QueryClientProvider>
  );
}

// The invite may name another address, so every refusal leads to sign-in.
test("a refused account can sign in as another one", () => {
  expect(refusedPage("share_no_access")).toContain("/sign-in?callbackURL=");

  const unverified = refusedPage(SHARE_EMAIL_UNVERIFIED);
  expect(unverified).toContain("Connect Google");
  expect(unverified).toContain("/sign-in?callbackURL=");
});
