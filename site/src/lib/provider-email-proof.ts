import type { BetterAuthOptions } from "better-auth";

type AccountHooks = NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["account"]>;
type AccountHook = NonNullable<NonNullable<AccountHooks["create"]>["after"]>;

/**
 * Mark an account's address verified once a provider vouches for it.
 *
 * Better Auth records the provider's answer when someone signs in with Google
 * or Apple, but connecting a provider to a password account leaves the address
 * unverified. The ID token stored with the connection carries the same answer:
 * the address, and whether the provider checked it.
 */
const proveEmail: AccountHook = async (account, context) => {
  if (!context || !account.idToken) {
    return;
  }

  const { internalAdapter, socialProviders } = context.context;
  const provider = socialProviders.find((p) => p.id === account.providerId);
  const proof = (await provider?.getUserInfo({ idToken: account.idToken }))?.user;
  if (!proof?.emailVerified || !proof.email) {
    return;
  }

  const user = await internalAdapter.findUserById(account.userId);
  if (!user || user.emailVerified || user.email !== proof.email.toLowerCase()) {
    return;
  }
  await internalAdapter.updateUser(user.id, { emailVerified: true });
};

// Connecting a provider a second time updates the stored account.
export const providerEmailProof: AccountHooks = {
  create: { after: proveEmail },
  update: { after: proveEmail },
};
