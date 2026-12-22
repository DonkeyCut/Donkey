import { expect, spyOn, test } from "bun:test";

import { formatMinorPrice, formatPrice } from "./format-price";

test("whole prices carry no decimals in any currency", () => {
  expect(formatPrice(20, "usd", "en")).toBe("$20");
  expect(formatPrice(59, "brl", "pt-BR")).toBe("R$\u00a059");
  expect(formatPrice(2800, "jpy", "en")).toBe("¥2,800");
  expect(formatPrice(19, "eur", "de")).toBe("19\u00a0€");
});

// Node's locale data writes a Japanese yen price with a full-width sign and
// Safari's with a plain one. Each runtime's spelling is stubbed, since the one
// running this test has only its own.
test("a yen price carries the plain sign on every runtime", () => {
  const runtime = spyOn(Number.prototype, "toLocaleString");
  try {
    for (const written of ["\uffe52,800", "\u00a52,800"]) {
      runtime.mockReturnValue(written);
      expect(formatPrice(2800, "jpy", "ja")).toBe("\u00a52,800");
    }
  } finally {
    runtime.mockRestore();
  }
});

test("a minor-unit price reads in its currency", () => {
  expect(formatMinorPrice(2950, "brl", "en")).toBe("R$29.50");
  expect(formatMinorPrice(1400, "jpy", "en")).toBe("¥1,400");
  expect(formatMinorPrice(1000, "usd", "en")).toBe("$10");
});
