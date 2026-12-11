/**
 * Runs after the payments project (playwright.config.ts `teardown`): removes every
 * account this run created (pay-<label>-<run id>@test.local) from the LOCAL stack.
 * Seeded accounts and other runs' accounts are not touched.
 */
import { RUN_ID, deleteAccounts, findAccounts, paymentsSuite, test } from "./fixtures";

paymentsSuite();

test("remove the accounts this run created", async () => {
  const escaped = RUN_ID.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const own = await findAccounts(new RegExp(`^pay-[a-z0-9-]+-${escaped}@test\\.local$`));
  await deleteAccounts(own.map((account) => account.id));
  const left = await findAccounts(new RegExp(`^pay-[a-z0-9-]+-${escaped}@test\\.local$`));
  test.expect(left).toEqual([]);
});
